import assert from "node:assert/strict";
import test from "node:test";

import { evaluateCodexHook } from "../scripts/lib/codex-watchdog-hook.mjs";

function stopResult(hookEventName, message, state = {}) {
  return evaluateCodexHook(
    { hook_event_name: hookEventName, last_assistant_message: message },
    state,
    {},
  );
}

// Regression: Herschel (01a26eee-1bf2) finished a 16,203-char read-only
// audit table as its SubagentStop final answer. The shared Stop guard
// treated the length as a no-progress narration stall and demanded an
// already-selected tool/action that no longer existed, looping
// recovery 1/3, 2/3, 3/3 until only the blocker line reached the parent.
// A subagent final answer is the completed deliverable; it must not
// enter narration recovery on length alone.
test("SubagentStop long final answer does not start narration recovery", () => {
  const result = stopResult("SubagentStop", "x".repeat(16_203));
  assert.equal(result.output, null);
  assert.equal(result.state.narrationRecoveryAttempts, 0);
});

test("SubagentStop does not extend an active recovery with a blocker report", () => {
  const first = stopResult("SubagentStop", "x".repeat(16_203));
  const followUp = stopResult(
    "SubagentStop",
    "Blocker confirmed: no pending authorised tool boundary exists to invoke.",
    first.state,
  );
  assert.equal(followUp.output, null);
  assert.equal(followUp.state.narrationRecoveryAttempts, 0);
});

test("SubagentStop still recovers a genuine announced tool emission stall", () => {
  const result = stopResult("SubagentStop", "I will run the tests now.");
  assert.equal(result.output?.decision, "block");
  assert.match(result.output?.reason || "", /GitHub Delivery recovery 1\/3/);
  assert.equal(result.state.narrationRecoveryAttempts, 1);
});

test("Stop long final answer keeps the existing narration recovery", () => {
  const result = stopResult("Stop", "x".repeat(16_203));
  assert.equal(result.output?.decision, "block");
  assert.match(result.output?.reason || "", /GitHub Delivery recovery 1\/3/);
  assert.equal(result.state.narrationRecoveryAttempts, 1);
});
