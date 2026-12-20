import { createProgressWatchdog } from "./watchdog-investigation-progress.mjs";
import {
  createEvidenceRegistry,
  deriveShellEvidenceDescriptor,
} from "./watchdog-evidence-registry.mjs";
import { classifyHookTool } from "./watchdog-progress-classifier.mjs";

const DEFAULT_MAX_NARRATION_RECOVERY_ATTEMPTS = 3;
const DEFAULT_STOP_FINALIZATION_CHAR_SOFT_LIMIT = 40_000;
const DEFAULT_STOP_FINALIZATION_CHAR_HARD_LIMIT = 64_000;
const TERMINAL_STOP_DISPOSITION_PATTERNS = [
  /\bno (?:further|additional) (?:tool\/action |tool |repository )?actions? (?:is|are|was|were) (?:authori[sz]ed|required|needed|available|possible)\b/i,
  /\bnothing (?:else|more) (?:is|was) (?:authori[sz]ed|required|needed)\b/i,
  /\b(?:cannot|can't|can not) (?:run|execute|perform|take|continue|proceed with) (?:the |that |this )?(?:selected next |selected |next )?(?:tool|action|step)\b/i,
  /\b(?:blocked|cannot proceed)\b[^.\n]{0,240}\b(?:unauthori[sz]ed|not authori[sz]ed|prohibited|forbidden|not (?:permitted|allowed))\b/i,
  /(?:^|[.!?][ \t]+)(?:(?:die|der) )?(?:recherche(?:auftrag)?|auftrag|aufgabe|prüfung|analyse) ist (?:vollständig |damit )?(?:abgeschlossen|erledigt|beendet)(?=[.!](?:\s|$)|$)/imu,
  /(?:^|[.!?][ \t]+)keine (?:weiteren? )?(?:autorisierten? )?aktion(?:en)? (?:ist |sind )?(?:mehr )?(?:offen|erforderlich|autorisiert)(?=[.!](?:\s|$)|$)/imu,
];
const REPORT_HEADING = /^#{1,6}[ \t]+\S/;
const REPORT_TABLE_DIVIDER = /^(?:\|[ \t]*)?:?-{3,}:?[ \t]*\|[ \t]*:?-{3,}:?/;
const STRUCTURED_STOP_RECOMMENDATION_HEADING = /^[ \t]*#{1,6}[ \t]+(?:[A-Z]\.[ \t]*)?Recommendation[ \t]*$/im;
const STRUCTURED_STOP_RECOMMENDATION_VALUE = /(?:^|\n)[ \t]*`?NEXT_ACTION\s*=\s*[A-Z][A-Z0-9_]*`?\s*$/i;
const EXPLICIT_STOP_ACTION_COMMITMENT = /^\s*(?:(?:let me|i(?:'|’)ll|i will|i need to|i(?:'|’)m going to|i am going to)\s+(?:just\s+|actually\s+)?(?:run|execute|invoke|call|issue|emit|grep|search|read|open|inspect|apply|patch|use|add|wire|edit|write|modify|update|remove|delete|fix|change)\b|(?:now|next|then|finally)[,:.!]?\s+(?:(?:let me|i(?:'|’)ll|i will|i need to|i(?:'|’)m going to|i am going to)\s+)?(?:just\s+|actually\s+)?(?:run|execute|invoke|call|issue|emit|grep|search|read|open|inspect|apply|patch|use|add|wire|edit|write|modify|update|remove|delete|fix|change)\b)/i;

export function classifyCodexTool(toolName, toolInput = {}) {
  const classification = classifyHookTool({ tool_name: toolName, tool_input: toolInput });
  if (classification.kind === "evidence") {
    return { kind: "read", volatility: classification.volatility || "stable" };
  }
  if (classification.kind === "state-change") return { kind: "write" };
  if (classification.kind === "delegate") return { kind: "delegate" };
  return { kind: "unknown" };
}

function hydrate(state, options) {
  const snapshot = state?.watchdog || state || {};
  const watchdogOptions = {
    ...snapshot,
    volatileReadIntervalMs: options.volatileReadIntervalMs,
    evidenceSoftLimit: options.evidenceSoftLimit,
    evidenceHardLimit: options.evidenceHardLimit,
    investigationCreditLimit: options.investigationCreditLimit,
  };
  if (options.finalizing) {
    // Bound the completed answer itself. A prior oversized response must
    // not put a short terminal reply over budget before it can be checked.
    const prior = snapshot.generatedCharsSinceProgress;
    const baseline = Number.isSafeInteger(prior) && prior > 0 ? prior : 0;
    watchdogOptions.generatedCharSoftLimit = baseline + options.stopFinalizationCharSoftLimit;
    watchdogOptions.generatedCharHardLimit = baseline + options.stopFinalizationCharHardLimit;
  }
  return createProgressWatchdog(watchdogOptions);
}

function hydrateEvidence(state) {
  return createEvidenceRegistry(state?.evidenceRegistry || null);
}

function hydrateNarrationRecoveryAttempts(state) {
  const value = state?.narrationRecoveryAttempts;
  return Number.isInteger(value) && value >= 0 ? value : 0;
}

function hydrateLocalPrWorkflowLocked(state) {
  return state?.localPrWorkflowLocked === true;
}

function stateOf(watchdog, evidenceRegistry, narrationRecoveryAttempts, localPrWorkflowLocked) {
  return {
    watchdog: watchdog.snapshot(),
    evidenceRegistry: evidenceRegistry.snapshot(),
    narrationRecoveryAttempts,
    localPrWorkflowLocked,
  };
}

function duplicateReason(decision) {
  if (decision.reason === "poll_too_soon") {
    return `Repeated volatile poll blocked for ${decision.retryAfterMs}ms. Reuse the current snapshot; when pending CI is the only blocker use scripts/ci-wait.mjs instead of manual polling.`;
  }
  return "Duplicate read blocked on unchanged state. Reuse the valid evidence already captured; read again only after relevant state changes or the prior result becomes failed, ambiguous, or stale.";
}

function coveredEvidenceReason(descriptor) {
  return `Authoritative evidence for ${descriptor.key} already covers this request in the current state. Reuse the captured evidence instead of re-reading the same resource with another filter or command shape.`;
}

function evidenceBudgetReason(decision) {
  return `Evidence exploration budget exhausted after ${decision.consecutiveEvidenceAttempts} consecutive reads/searches without execution or state progress. Synthesise the evidence already gathered and take the next focused execution step, make the authorised change, or report the concrete blocker before reading more.`;
}

function evidenceWarning(decision) {
  return `GitHub Delivery progress guard: ${decision.consecutiveEvidenceAttempts} consecutive evidence reads/searches have occurred without execution or state progress. Synthesise what is already known and choose the next focused action; any additional reading should be narrowly justified.`;
}

function inputChars(value) {
  try {
    return JSON.stringify(value ?? null).length;
  } catch {
    return String(value ?? "").length;
  }
}

function shellCommand(input) {
  const name = String(input?.tool_name || input?.toolName || "");
  if (name !== "Bash" && !/(?:^|__)shell(?:_|$)/i.test(name)) return "";
  const toolInput = input?.tool_input ?? input?.toolInput ?? {};
  return typeof toolInput?.command === "string" ? toolInput.command : "";
}

function shellEvidenceDescriptor(input) {
  const command = shellCommand(input);
  return command ? deriveShellEvidenceDescriptor(command) : null;
}

function selectsLocalPrWorkflow(input) {
  const command = shellCommand(input);
  return /^\s*(?:&\s*)?node(?:\.exe)?\s+(?:"[^"]*workflow-brief\.mjs"|'[^']*workflow-brief\.mjs'|\S*workflow-brief\.mjs)\s+create-pr-from-local-work(?:\s|$)/i.test(command);
}

function directLocalPrPublication(input) {
  const command = shellCommand(input);
  if (!command) return false;
  return (
    /(?:^|[;&|]\s*)(?:&\s*)?git(?:\.exe)?(?:\s+-C\s+(?:"[^"]+"|'[^']+'|\S+))?\s+push(?:\s|$)/i.test(command)
    || /(?:^|[;&|]\s*)(?:&\s*)?gh(?:\.exe)?\s+pr\s+create(?:\s|$)/i.test(command)
  );
}

function responseExplicitlyFailed(response) {
  if (!response || typeof response !== "object") return false;
  if (response.error) return true;
  if (response.success === false || response.ok === false) return true;
  const status = String(response.status || response.conclusion || "").toLowerCase();
  return ["failed", "failure", "error", "cancelled", "canceled", "rejected"].includes(status);
}

function recoveryReason(attempt, maxAttempts) {
  return `GitHub Delivery recovery ${attempt}/${maxAttempts}: no tool/action boundary followed the selected next step. Do not narrate or restate the plan. The next assistant action must invoke the already-selected tool/action if authorised; if it cannot run, report the concrete blocker once.`;
}

function hasTerminalStopDisposition(message) {
  return TERMINAL_STOP_DISPOSITION_PATTERNS.some((pattern) => pattern.test(message));
}

function hasStructuredStopRecommendation(message) {
  return (
    STRUCTURED_STOP_RECOMMENDATION_HEADING.test(message)
    && STRUCTURED_STOP_RECOMMENDATION_VALUE.test(message)
  );
}

export function hasStopFinalizationDisposition(message) {
  return hasTerminalStopDisposition(message) || hasStructuredStopRecommendation(message);
}

function reportLineIdentity(line) {
  // Wrapping a looping status sentence at different widths does not give
  // it a second distinct observation.
  const sentences = line.split(/(?<=[.!?])\s+/);
  return sentences.every((part) => part === sentences[0]) ? sentences[0] : line;
}

function hasReportStructure(message) {
  let structured = false;
  let gap = false;
  const body = new Set();
  for (const raw of message.split("\n")) {
    const line = raw.trim();
    if (!line) {
      gap = body.size > 0;
      continue;
    }
    if (REPORT_HEADING.test(line) || REPORT_TABLE_DIVIDER.test(line)) {
      structured = true;
    } else {
      if (gap) structured = true;
      if (body.size < 2) body.add(reportLineIdentity(line));
    }
    if (structured && body.size >= 2) return true;
  }
  return false;
}

function announcesGermanToolAction(clause) {
  const text = clause.replace(/^(jetzt|nun|als nächstes) (\p{L}+) ich\b/iu, "ich $2 $1");
  if (!/^ich /i.test(text)) return false;
  const [action] = text.split(/ (?:und|aber|sondern) (?=(?:ich|werde|führe|rufe|starte|teste|prüfe|lese|öffne|ändere|installiere) )/iu, 1);
  if (/\b(?:nicht|nichts|nie(?:mals)?|kein(?:e|en|em|er|es)?|(?:erst|nur) (?:nach|mit|bei)|wenn|falls|sofern)\b/i.test(action)) {
    return false;
  }
  return /^ich (?:führe|rufe|starte|teste|prüfe|lese|öffne|ändere|installiere) (?:jetzt|nun|als nächstes)\b/iu.test(action)
    || /^ich werde .{0,160}(?<=\s)(?:ausführen|aufrufen|starten|testen|prüfen|lesen|öffnen|ändern|installieren)\b/iu.test(action);
}

function hasExplicitStopActionCommitment(message) {
  return String(message || "")
    .split(/\r?\n+/)
    .flatMap((line) => line.split(/(?<=[.!?])\s+/))
    .some((clause) => {
      const text = clause.trim().replace(/^(?:[-+*]|\d+[.)])\s+/, "");
      return EXPLICIT_STOP_ACTION_COMMITMENT.test(text) || announcesGermanToolAction(text);
    });
}

function stopDecision(watchdog, input, recoveryAttempts, maxRecoveryAttempts) {
  const message = input.last_assistant_message || "";
  const decision = watchdog.observeAssistantDelta(message, { final: true });
  if (decision.reason === "tool_protocol_emission_stall") {
    return {
      output: {
        continue: false,
        stopReason: decision.reason,
        systemMessage: "GitHub Delivery stopped a repeated tool-protocol artifact stall.",
      },
      recoveryAttempts,
    };
  }

  const announcedToolAction = hasExplicitStopActionCommitment(message);
  const subagentLengthOnly = input.hook_event_name === "SubagentStop"
    && recoveryAttempts === 0
    && decision.reason === "no_progress_generation_budget_exhausted";
  if (
    !announcedToolAction
    && (decision.action !== "interrupt" || subagentLengthOnly)
    && (recoveryAttempts === 0 || hasStopFinalizationDisposition(message))
  ) {
    return { output: null, recoveryAttempts: 0 };
  }

  const nextAttempt = recoveryAttempts + 1;
  if (nextAttempt > maxRecoveryAttempts) {
    return {
      output: {
        continue: false,
        stopReason: "no_progress_stall_after_bounded_recovery",
        systemMessage: `GitHub Delivery stopped a no-progress narration stall after ${maxRecoveryAttempts} corrective continuations without a real tool/action boundary.`,
      },
      recoveryAttempts: nextAttempt,
    };
  }

  return {
    output: {
      decision: "block",
      reason: recoveryReason(nextAttempt, maxRecoveryAttempts),
    },
    recoveryAttempts: nextAttempt,
  };
}

export function evaluateCodexHook(input, state = {}, options = {}) {
  const event = input?.hook_event_name;
  const message = typeof input?.last_assistant_message === "string"
    ? input.last_assistant_message
    : "";
  const stopFinalizationCharSoftLimit =
    options.stopFinalizationCharSoftLimit ?? DEFAULT_STOP_FINALIZATION_CHAR_SOFT_LIMIT;
  const stopFinalizationCharHardLimit =
    options.stopFinalizationCharHardLimit ?? DEFAULT_STOP_FINALIZATION_CHAR_HARD_LIMIT;
  let narrationRecoveryAttempts = hydrateNarrationRecoveryAttempts(state);
  // Report structure selects the final-answer budget only. It cannot resolve
  // a pending action or skip the watchdog's intent and protocol checks.
  const finalizing = (
    (event === "Stop" || (event === "SubagentStop" && narrationRecoveryAttempts > 0))
    && message.length <= Math.max(DEFAULT_STOP_FINALIZATION_CHAR_HARD_LIMIT, stopFinalizationCharHardLimit)
    && (hasStopFinalizationDisposition(message)
      || (narrationRecoveryAttempts === 0 && hasReportStructure(message)))
  );
  const config = {
    now: options.now ?? Date.now(),
    volatileReadIntervalMs: options.volatileReadIntervalMs ?? 30_000,
    maxSubagentInputChars: options.maxSubagentInputChars ?? 6_000,
    evidenceSoftLimit: options.evidenceSoftLimit ?? 32,
    evidenceHardLimit: options.evidenceHardLimit ?? 64,
    investigationCreditLimit: options.investigationCreditLimit,
    maxNarrationRecoveryAttempts:
      options.maxNarrationRecoveryAttempts ?? DEFAULT_MAX_NARRATION_RECOVERY_ATTEMPTS,
    finalizing,
    stopFinalizationCharSoftLimit,
    stopFinalizationCharHardLimit,
  };
  if (
    !Number.isInteger(config.maxNarrationRecoveryAttempts)
    || config.maxNarrationRecoveryAttempts < 1
  ) {
    throw new Error("maxNarrationRecoveryAttempts must be a positive integer");
  }

  const watchdog = hydrate(state, config);
  const evidenceRegistry = hydrateEvidence(state);
  let localPrWorkflowLocked = hydrateLocalPrWorkflowLocked(state);
  let output = null;

  if (event === "PreToolUse") {
    // Reaching the real tool boundary resolves a narration-only recovery even if
    // economy policy later blocks the selected tool as duplicate or too broad.
    watchdog.recordToolStart();
    narrationRecoveryAttempts = 0;

    if (localPrWorkflowLocked && directLocalPrPublication(input)) {
      output = {
        decision: "block",
        reason: "create_pr_direct_write_forbidden: create-pr-from-local-work is locked; use the canonical publication planner and scripts/github-mutate.mjs instead of direct git push or gh pr create.",
      };
    } else {
      const classification = classifyHookTool(input);
      if (classification.kind === "evidence") {
        const descriptor = shellEvidenceDescriptor(input);
        const generation = watchdog.snapshot().stateGeneration;
        const coverageDecision = descriptor
          ? evidenceRegistry.decide({
              stateGeneration: generation,
              key: descriptor.key,
              requires: descriptor.covers,
            })
          : { action: "allow" };

        if (coverageDecision.action === "block") {
          output = { decision: "block", reason: coveredEvidenceReason(descriptor) };
        } else {
          const read = {
            toolName: input.tool_name,
            input: input.tool_input,
            volatility: classification.volatility || "stable",
            now: config.now,
          };
          const readDecision = watchdog.decideRead({ ...read, record: false });
          if (readDecision.action === "block") {
            output = { decision: "block", reason: duplicateReason(readDecision) };
          } else {
            const budgetDecision = watchdog.chargeEvidenceAttempt();
            if (budgetDecision.action === "block") {
              output = {
                decision: "block",
                reason: evidenceBudgetReason(budgetDecision),
              };
            } else {
              watchdog.decideRead({ ...read, record: true });
              if (budgetDecision.action === "warn") {
                output = {
                  hookSpecificOutput: {
                    hookEventName: "PreToolUse",
                    additionalContext: evidenceWarning(budgetDecision),
                  },
                };
              }
            }
          }
        }
      } else if (
        classification.kind === "delegate" &&
        inputChars(input.tool_input) > config.maxSubagentInputChars
      ) {
        output = {
          decision: "block",
          reason: `Subagent brief exceeds the ${config.maxSubagentInputChars}-character context budget. Compact it to the task, target refs/files, required checks, and output schema; reference source files instead of copying large context blocks.`,
        };
      }
    }
  } else if (event === "PostToolUse") {
    if (selectsLocalPrWorkflow(input) && !responseExplicitlyFailed(input.tool_response)) {
      localPrWorkflowLocked = true;
    }
    const classification = classifyHookTool(input);
    if (classification.kind === "state-change") {
      watchdog.recordStateProgress("tool_state_change_completed");
    } else if (classification.kind === "execution") {
      watchdog.recordExecutionProgress({ kind: "tool_execution_completed", toolName: input.tool_name });
    } else if (classification.kind === "evidence" && !responseExplicitlyFailed(input.tool_response)) {
      watchdog.recordEvidenceResult({
        toolName: input.tool_name,
        input: input.tool_input,
        volatility: classification.volatility || "stable",
        response: input.tool_response,
      });
      const descriptor = shellEvidenceDescriptor(input);
      if (descriptor) {
        evidenceRegistry.record({
          stateGeneration: watchdog.snapshot().stateGeneration,
          key: descriptor.key,
          covers: descriptor.covers,
          authoritative: descriptor.authoritative,
        });
      }
    }
    // PostToolUse must never replace or truncate a successful tool result. Doing
    // so destroys evidence after the tool ran and can cause the model to re-read
    // the same source with another command. Compact at the source/helper instead.
  } else if (event === "Stop" || event === "SubagentStop") {
    const stop = stopDecision(
      watchdog,
      input,
      narrationRecoveryAttempts,
      config.maxNarrationRecoveryAttempts,
    );
    output = stop.output;
    narrationRecoveryAttempts = stop.recoveryAttempts;
  }

  const nextState = stateOf(watchdog, evidenceRegistry, narrationRecoveryAttempts, localPrWorkflowLocked);
  // Another hook can continue this turn. Accepted answers are not pending
  // narration and must not consume the next reply's character budget.
  if (finalizing && output === null) nextState.watchdog.generatedCharsSinceProgress = 0;
  return { output, state: nextState };
}
