import assert from "node:assert/strict";
import test from "node:test";

import { tempFixture } from "../helpers/temp-fixture.mjs";
import { runCodexWatchdogHook } from "../../scripts/codex-watchdog-hook.mjs";
import { createProgressWatchdog } from "../../scripts/lib/agent-progress-watchdog.mjs";
import { evaluateCodexHook } from "../../scripts/lib/codex-watchdog-hook.mjs";

function beginNarrationRecovery() {
  const first = evaluateCodexHook(
    {
      hook_event_name: "Stop",
      session_id: "s1",
      turn_id: "t1",
      stop_hook_active: false,
      last_assistant_message: "Let me read the reference.\n".repeat(4),
    },
    {},
  );

  assert.equal(first.output.decision, "block");
  assert.match(first.output.reason, /recovery 1\/3/i);
  return first;
}

// Sanitized replay of a 36,924-character research answer. The next request
// used the same model in the same chat and was blocked after three retries.
test("a finished research report leaves the next same-model prompt usable", () => {
  const options = { stateRoot: tempFixture("gd-research-stop-") };
  const session = { session_id: "research", model: "same-model" };
  const report = [
    "# Auswertung der Messungen",
    "Die Ergebnisse der Quellenprüfung.\n".repeat(1_050),
    "## Bewertung",
    "| Variante | Laufzeit |",
    "| --- | --- |",
    "| A | 15 ms |",
    "Die Messwerte stammen aus den vorliegenden Berichten.",
    "Alle Dateien blieben unverändert.",
  ].join("\n");
  const result = runCodexWatchdogHook({
    ...session, turn_id: "research", hook_event_name: "Stop", last_assistant_message: report,
  }, options);

  assert.equal(result.output, null);
  assert.equal(result.state.narrationRecoveryAttempts, 0);
  assert.equal(result.state.narrationRecoveryProbation, false);
  assert.equal(result.state.stopAfterRecoveredTool, false);
  // Another Stop hook can continue this turn after our hook accepted it.
  const followUp = runCodexWatchdogHook({
    ...session, turn_id: "research", hook_event_name: "Stop",
    stop_hook_active: true, last_assistant_message: "Fertig.",
  }, options);
  assert.equal(followUp.output, null);
  const next = runCodexWatchdogHook({
    ...session, turn_id: "implementation", hook_event_name: "UserPromptSubmit",
    prompt: "Bitte implementiere Variante A.",
  }, options);
  assert.equal(next.output, null);
});

for (const terminal of [
  "Die Recherche ist abgeschlossen. Eine GitHub-Auslieferung ist durch den Auftrag ausgeschlossen.",
  "Keine weitere autorisierte Aktion offen.",
  "Der Rechercheauftrag ist vollständig erledigt.",
]) {
  test(`a German terminal reply ends an existing recovery: ${terminal}`, () => {
    const options = { stateRoot: tempFixture("gd-terminal-stop-") };
    const common = { session_id: "legacy", turn_id: "research", hook_event_name: "Stop" };
    const first = runCodexWatchdogHook({
      ...common, last_assistant_message: "Let me read the reference.\n".repeat(500),
    }, options);
    assert.equal(first.output.decision, "block");
    assert.equal(first.state.stopAfterRecoveredTool, true);

    const result = runCodexWatchdogHook({
      ...common, stop_hook_active: true, last_assistant_message: terminal,
    }, options);
    assert.equal(result.output, null);
    assert.equal(result.state.narrationRecoveryAttempts, 0);
    assert.equal(result.state.narrationRecoveryProbation, false);
    assert.equal(result.state.stopAfterRecoveredTool, false);
  });
}

test("a long multi-paragraph answer needs no special heading or English sign-off", () => {
  for (const gap of ["\r\n\r\n", "\n\n\n", "\r\n \r\n\t\r\n"]) {
    const result = evaluateCodexHook({
      hook_event_name: "Stop",
      last_assistant_message: "Résumé des observations." + gap + "Les résultats sont disponibles. ".repeat(600),
    });
    assert.equal(result.output, null);
  }
});

test("a standalone table is a report even without surrounding prose", () => {
  const rows = Array.from({ length: 1_000 }, (_, i) => "| Option " + i + " | " + i + " ms |");
  const result = evaluateCodexHook({
    hook_event_name: "Stop",
    last_assistant_message: ["| Name | Zeit |", "| --- | ---: |", ...rows].join("\n"),
  });
  assert.equal(result.output, null);
});

test("German negation and conditions do not announce a tool call", () => {
  for (const statement of [
    "Ich werde nichts installieren.",
    "Ich werde die Tests nicht ausführen.",
    "Ich werde die Tests niemals ausführen.",
    "Ich werde die Tests nur nach deiner Freigabe ausführen.",
    "Ich führe jetzt keine Änderungen aus.",
    "Ich werde erst nach Freigabe die Tests ausführen.",
    "Ich werde die Tests ausführen, wenn die Freigabe vorliegt.",
  ]) {
    const result = evaluateCodexHook({
      hook_event_name: "Stop", last_assistant_message: statement,
    });
    assert.equal(result.output, null, statement);
  }
});

test("a German completion with a new tool commitment stays in recovery", () => {
  const first = beginNarrationRecovery();
  for (const action of [
    "Ich führe jetzt die Tests aus.",
    "Jetzt führe ich die Tests aus.",
    "Ich werde jetzt die Datei ändern.",
    "Ich werde jetzt erst die Tests ausführen.",
    "Ich werde jetzt die Datei README.md ändern.",
    "Ich führe jetzt die Tests aus und ändere nichts.",
    "Ich führe jetzt die Tests aus und werde nichts ändern.",
  ]) {
    const result = evaluateCodexHook({
      hook_event_name: "Stop",
      last_assistant_message: "Die Recherche ist abgeschlossen. " + action,
    }, first.state);
    assert.match(result.output?.reason ?? "", /recovery 2\/3/i, action);
  }
});

test("a quoted or disputed completion cannot end recovery", () => {
  const first = beginNarrationRecovery();
  for (const statement of [
    "Die Behauptung „Die Recherche ist abgeschlossen.“ ist falsch.",
    "Die Recherche ist nicht abgeschlossen.",
    "„Keine weitere autorisierte Aktion offen.“ stimmt hier nicht.",
  ]) {
    const result = evaluateCodexHook({
      hook_event_name: "Stop", last_assistant_message: statement,
    }, first.state);
    assert.match(result.output?.reason ?? "", /recovery 2\/3/i, statement);
  }
});

test("a heading over a repeating progress message keeps the active-work budget", () => {
  const result = evaluateCodexHook({
    hook_event_name: "Stop",
    last_assistant_message: "# Fortschritt\n\n" + "Ich arbeite weiter an der Auswertung. ".repeat(500),
  });
  assert.match(result.output?.reason ?? "", /recovery 1\/3/i);
});

test("reflowing the same status sentence does not turn it into a report", () => {
  const status = "Reading the reference now. ";
  const result = evaluateCodexHook({
    hook_event_name: "Stop",
    last_assistant_message: "# Progress\n" + status.repeat(250) + "\n" + status.repeat(400),
  });
  assert.match(result.output?.reason ?? "", /recovery 1\/3/i);
});

test("a structured report still detects a pending action or malformed tool protocol", () => {
  const report = `# Ergebnisse\n${"Ein Befund. ".repeat(1_200)}\n`;
  for (const action of [
    "I will run the tests now.",
    "Ich werde jetzt die Tests ausführen.",
    "- I will run the tests now.",
    "- Ich führe jetzt die Tests aus.",
    "1. Ich führe jetzt die Tests aus.",
    "I will check the file\nI will check the file\nI will check the file",
  ]) {
    const result = evaluateCodexHook({
      hook_event_name: "Stop", last_assistant_message: report + action,
    });
    assert.match(result.output?.reason ?? "", /recovery 1\/3/i);
  }
  const malformed = evaluateCodexHook({
    hook_event_name: "Stop", last_assistant_message: report + "<atool></atool>\n<atool></atool>",
  });
  assert.equal(malformed.output.stopReason, "tool_protocol_emission_stall");
});

test("only the final delta closes an unterminated clause and it does not add a character", () => {
  const message = "I will check the file\nI will check the file\nI will check the file";
  const stream = createProgressWatchdog();
  assert.equal(stream.observeAssistantDelta(message).action, "allow");
  assert.equal(stream.observeAssistantDelta("\n").reason, "no_progress_stall");

  const final = createProgressWatchdog();
  assert.equal(final.observeAssistantDelta(message, { final: true }).reason, "no_progress_stall");
  assert.equal(final.snapshot().generatedCharsSinceProgress, message.length);
});

test("a heading qualifies a report on a fresh Stop but cannot cancel a pending tool action", () => {
  const first = beginNarrationRecovery();
  const input = {
    hook_event_name: "Stop",
    last_assistant_message: "# Measurements\nFirst result.\n" + "Second result. ".repeat(1_000),
  };
  assert.equal(evaluateCodexHook(input).output, null);
  assert.match(evaluateCodexHook(input, first.state).output?.reason ?? "", /recovery 2\/3/i);

  const short = { ...input, last_assistant_message: "# Progress\nReading the reference now.\nOne file remains." };
  assert.match(evaluateCodexHook(short, first.state).output?.reason ?? "", /recovery 2\/3/i);
});

test("the completed answer hard limit also holds below the ordinary generation limit", () => {
  const options = { stopFinalizationCharSoftLimit: 500, stopFinalizationCharHardLimit: 1_000 };
  const plain = evaluateCodexHook({ hook_event_name: "Stop", last_assistant_message: "x".repeat(1_001) }, {}, options);
  assert.equal(plain.output, null);
  for (const length of [999, 1_000, 1_001, 11_999]) {
    const result = evaluateCodexHook({
      hook_event_name: "Stop",
      last_assistant_message: "# Summary\nOne.\nTwo.".padEnd(length, "x"),
    }, {}, options);
    assert.equal(result.output?.decision, length < 1_000 ? undefined : "block", String(length));
  }
});

test("a terminal SubagentStop can resolve a long action announcement", () => {
  const hook_event_name = "SubagentStop";
  const first = evaluateCodexHook({
    hook_event_name, last_assistant_message: "Ich führe jetzt die Tests aus. " + "x".repeat(15_000),
  });
  assert.match(first.output?.reason ?? "", /recovery 1\/3/i);
  const final = evaluateCodexHook({
    hook_event_name, last_assistant_message: "Keine weitere autorisierte Aktion offen.",
  }, first.state);
  assert.equal(final.output, null);
  assert.equal(final.state.narrationRecoveryAttempts, 0);
});

test("a terminal reply after a denied recovery read leaves the next tool usable", () => {
  const options = { stateRoot: tempFixture("gd-denied-recovery-") };
  const session = { session_id: "denied", turn_id: "same", model: "same-model" };
  const hook = (event) => runCodexWatchdogHook({ ...session, ...event }, options);
  const read = {
    hook_event_name: "PreToolUse", tool_name: "mcp__github__fetch_file",
    tool_input: { repo: "o/r", path: "README.md", ref: "abc" },
  };
  assert.equal(hook(read).output, null);
  assert.equal(hook({ ...read, hook_event_name: "PostToolUse", tool_response: { ok: true } }).output, null);
  const first = hook({ hook_event_name: "Stop", last_assistant_message: "Let me read the reference.\n".repeat(500) });
  assert.equal(first.state.stopAfterRecoveredTool, true);
  assert.equal(hook(read).output.decision, "block");
  const final = hook({ hook_event_name: "Stop", last_assistant_message: "Keine weitere autorisierte Aktion offen." });
  assert.equal(final.output, null);
  assert.equal(final.state.stopAfterRecoveredTool, false);
  const other = { ...read, tool_input: { ...read.tool_input, path: "other.md" } };
  assert.equal(hook(other).output, null);
  assert.equal(hook({ ...other, hook_event_name: "PostToolUse", tool_response: { ok: true } }).output, null);
  assert.equal(hook({ hook_event_name: "UserPromptSubmit", turn_id: "next", prompt: "Next." }).output, null);
});

test("Stop allows a completed final report even when it exceeds the streaming generation budget", () => {
  const report = [
    "# Independent acceptance review",
    "The read-only review is complete.",
    "D144_VERDICT = REJECTED",
    "No further action is authorized.",
    "Evidence follows.",
    "x".repeat(12_500),
  ].join("\n");

  const result = evaluateCodexHook(
    {
      hook_event_name: "Stop",
      session_id: "s1",
      turn_id: "t1",
      stop_hook_active: false,
      last_assistant_message: report,
    },
    {},
  );

  assert.equal(result.output, null);
  assert.equal(result.state.narrationRecoveryAttempts, 0);
});

test("Stop treats a long completed recommendation as finalization without requiring a magic terminal phrase", () => {
  const report = [
    "# Contract sufficiency analysis",
    "F03_CONTRACT_SUFFICIENT = false",
    "The accepted authority does not define a representation-independent semantic alias predicate.",
    "x".repeat(20_000),
    "## G. Recommendation",
    "`NEXT_ACTION = AUTHOR_NARROW_AUTHORITY_CORRECTION`",
  ].join("\n");

  const result = evaluateCodexHook(
    {
      hook_event_name: "Stop",
      session_id: "s2",
      turn_id: "t2",
      stop_hook_active: false,
      last_assistant_message: report,
    },
    {},
  );

  assert.equal(result.output, null);
  assert.equal(result.state.narrationRecoveryAttempts, 0);
});

test("Stop ends active recovery when the corrective continuation reports a terminal disposition", () => {
  const first = beginNarrationRecovery();

  const terminal = evaluateCodexHook(
    {
      hook_event_name: "Stop",
      session_id: "s1",
      turn_id: "t1",
      stop_hook_active: true,
      last_assistant_message:
        "No further action is authorized. The read-only review is complete.",
    },
    first.state,
  );

  assert.equal(terminal.output, null);
  assert.equal(terminal.state.narrationRecoveryAttempts, 0);
});

test("Stop ends active recovery when the corrective continuation cannot execute the selected next action", () => {
  const first = beginNarrationRecovery();

  const terminal = evaluateCodexHook(
    {
      hook_event_name: "Stop",
      session_id: "s3",
      turn_id: "t3",
      stop_hook_active: true,
      last_assistant_message:
        "Cannot execute the selected next action: the user explicitly prohibited creating authority and required stopping after the recommendation.",
    },
    first.state,
  );

  assert.equal(terminal.output, null);
  assert.equal(terminal.state.narrationRecoveryAttempts, 0);
});

test("Stop ends active recovery when the corrective continuation reports an explicit authorization blocker", () => {
  const first = beginNarrationRecovery();

  const terminal = evaluateCodexHook(
    {
      hook_event_name: "Stop",
      session_id: "s4",
      turn_id: "t4",
      stop_hook_active: true,
      last_assistant_message:
        "Blocked: authoring the recommended authority correction is explicitly unauthorized by the user.",
    },
    first.state,
  );

  assert.equal(terminal.output, null);
  assert.equal(terminal.state.narrationRecoveryAttempts, 0);
});

test("Stop ends active recovery for the Grok trace wording 'not authorized'", () => {
  const first = beginNarrationRecovery();

  const terminal = evaluateCodexHook(
    {
      hook_event_name: "Stop",
      session_id: "grok-s1",
      turn_id: "grok-t1",
      stop_hook_active: true,
      last_assistant_message:
        "Blocked: creating the selected programme-owner authority is not authorized because the governing request explicitly says, ‘Do not create a new authority yet.’",
    },
    first.state,
  );

  assert.equal(terminal.output, null);
  assert.equal(terminal.state.narrationRecoveryAttempts, 0);
});

test("Stop ends active recovery for the Grok trace wording 'Cannot proceed: ... prohibited'", () => {
  const first = beginNarrationRecovery();

  const terminal = evaluateCodexHook(
    {
      hook_event_name: "Stop",
      session_id: "grok-s2",
      turn_id: "grok-t2",
      stop_hook_active: true,
      last_assistant_message:
        "Cannot proceed: the selected repository write is expressly prohibited until the user grants new authority.",
    },
    first.state,
  );

  assert.equal(terminal.output, null);
  assert.equal(terminal.state.narrationRecoveryAttempts, 0);
});

test("terminal wording does not end recovery when the same response announces another tool action", () => {
  const first = beginNarrationRecovery();

  const mixed = evaluateCodexHook(
    {
      hook_event_name: "Stop",
      session_id: "s1",
      turn_id: "t1",
      stop_hook_active: true,
      last_assistant_message:
        "No further action is authorized. Let me read one more reference.",
    },
    first.state,
  );

  assert.equal(mixed.output.decision, "block");
  assert.match(mixed.output.reason, /recovery 2\/3/i);
  assert.equal(mixed.state.narrationRecoveryAttempts, 2);
});

test("a reported blocker does not end recovery when the same response announces another tool action", () => {
  const first = beginNarrationRecovery();

  const mixed = evaluateCodexHook(
    {
      hook_event_name: "Stop",
      session_id: "s5",
      turn_id: "t5",
      stop_hook_active: true,
      last_assistant_message:
        "Cannot execute the selected next action because it is unauthorized. I will read one more reference.",
    },
    first.state,
  );

  assert.equal(mixed.output.decision, "block");
  assert.match(mixed.output.reason, /recovery 2\/3/i);
  assert.equal(mixed.state.narrationRecoveryAttempts, 2);
});

test("terminal wording cannot bypass the completed-answer hard generation bound", () => {
  const report = [
    "# Final report",
    "No further action is authorized.",
    "x".repeat(65_000),
  ].join("\n");

  const result = evaluateCodexHook(
    {
      hook_event_name: "Stop",
      session_id: "s6",
      turn_id: "t6",
      stop_hook_active: false,
      last_assistant_message: report,
    },
    {},
  );

  assert.equal(result.output.decision, "block");
  assert.match(result.output.reason, /recovery 1\/3/i);

  const terminal = evaluateCodexHook({
    hook_event_name: "Stop",
    last_assistant_message: "Keine weitere autorisierte Aktion offen.",
  }, result.state);
  assert.equal(terminal.output, null);
  assert.equal(terminal.state.narrationRecoveryAttempts, 0);

  const repeated = evaluateCodexHook({
    hook_event_name: "Stop", last_assistant_message: report,
  }, result.state);
  assert.match(repeated.output?.reason ?? "", /recovery 2\/3/i);
});

test("completed-answer allowance does not hide a genuine repeated tool-intent stall", () => {
  const report = `${"Let me read the reference.\n".repeat(4)}${"x".repeat(20_000)}`;

  const result = evaluateCodexHook(
    {
      hook_event_name: "Stop",
      session_id: "s7",
      turn_id: "t7",
      stop_hook_active: false,
      last_assistant_message: report,
    },
    {},
  );

  assert.equal(result.output.decision, "block");
  assert.match(result.output.reason, /recovery 1\/3/i);
});

test("long finalization candidate with a new tool action remains in recovery", () => {
  const report = [
    "# Final report",
    "No further action is authorized.",
    "x".repeat(20_000),
    "I will read one more reference.",
  ].join("\n");

  const result = evaluateCodexHook(
    {
      hook_event_name: "Stop",
      session_id: "s8",
      turn_id: "t8",
      stop_hook_active: false,
      last_assistant_message: report,
    },
    {},
  );

  assert.equal(result.output.decision, "block");
  assert.match(result.output.reason, /recovery 1\/3/i);
});
