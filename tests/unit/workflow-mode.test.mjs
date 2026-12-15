import assert from "node:assert/strict";
import test from "node:test";

import { listDeliveryWorkflowProfiles } from "../../scripts/lib/delivery-workflow-profiles.mjs";
import {
  allowedMutationModes,
  validateWorkflowMutationMode,
} from "../../scripts/lib/workflow-mode.mjs";

test("full review accepts read-only, review, and maintainer modes", () => {
  assert.deepEqual(allowedMutationModes("references/full-review-pr.md"), [
    "read-only",
    "review",
    "maintainer",
  ]);
  for (const mutationMode of ["read-only", "review", "maintainer"]) {
    assert.equal(
      validateWorkflowMutationMode({
        workflow: "references/full-review-pr.md",
        mutationMode,
      }).valid,
      true,
      mutationMode,
    );
  }
});

test("read-only workflows reject elevated modes", () => {
  for (const workflow of ["references/status.md", "references/open-work-status.md"]) {
    assert.deepEqual(allowedMutationModes(workflow), ["read-only"]);
    assert.equal(
      validateWorkflowMutationMode({ workflow, mutationMode: "read-only" }).valid,
      true,
      workflow,
    );
    const denied = validateWorkflowMutationMode({ workflow, mutationMode: "maintainer" });
    assert.equal(denied.valid, false, workflow);
    assert.equal(denied.reason, "mode_denied_by_workflow", workflow);
  }
});

test("watch accepts only its declared read-only and autonomous modes", () => {
  assert.equal(
    validateWorkflowMutationMode({
      workflow: "references/watch-pr.md",
      mutationMode: "read-only",
    }).valid,
    true,
  );
  assert.equal(
    validateWorkflowMutationMode({
      workflow: "references/watch-pr.md",
      mutationMode: "autonomous",
    }).valid,
    true,
  );
  assert.equal(
    validateWorkflowMutationMode({
      workflow: "references/watch-pr.md",
      mutationMode: "review",
    }).valid,
    false,
  );
});

test("supersede and overtake require maintainer mode", () => {
  for (const workflow of [
    "references/supersede-pr.md",
    "references/overtake-pr.md",
  ]) {
    assert.deepEqual(allowedMutationModes(workflow), ["maintainer"]);
    assert.equal(
      validateWorkflowMutationMode({
        workflow,
        mutationMode: "maintainer",
      }).valid,
      true,
    );
    const denied = validateWorkflowMutationMode({
      workflow,
      mutationMode: "review",
    });
    assert.equal(denied.valid, false);
    assert.equal(denied.reason, "mode_denied_by_workflow");
  }
});

test("unknown workflows fail closed", () => {
  const result = validateWorkflowMutationMode({
    workflow: "references/typo.md",
    mutationMode: "review",
  });
  assert.equal(result.valid, false);
  assert.equal(result.reason, "unknown_workflow");
  assert.deepEqual(result.allowedModes, []);
});

test("each controller ID has exactly the gate modes of its declared reference", () => {
  const unmapped = [];
  for (const { workflow, workflowPath } of listDeliveryWorkflowProfiles()) {
    const allowed = allowedMutationModes(workflowPath);
    assert.deepEqual(allowedMutationModes(workflow), allowed, workflow);
    if (!allowed) unmapped.push(workflow);
    for (const mutationMode of ["read-only", "review", "maintainer", "autonomous"]) {
      const result = validateWorkflowMutationMode({ workflow, mutationMode });
      assert.equal(result.valid, allowed?.includes(mutationMode) ?? false, workflow);
      if (!allowed) assert.equal(result.reason, "unknown_workflow");
    }
  }
  assert.deepEqual(unmapped.sort(), [
    "agent-brief", "issue-workflows", "out-of-scope", "prepare-and-merge-pr",
    "resolve-conflicts", "spec-standards-review", "stacked-prs",
  ]);
});

test("noncanonical, inherited and non-string keys cannot select a workflow", () => {
  for (const workflow of ["status.md", "references/status", "../status", "constructor", "__proto__", ["status"], null]) {
    assert.equal(allowedMutationModes(workflow), null);
  }
});
