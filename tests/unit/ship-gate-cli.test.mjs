import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";

import { tempFixture } from "../helpers/temp-fixture.mjs";
import { createDeliveryWorkflowController } from "../../scripts/lib/delivery-workflow-controller.mjs";
import { snapshotIntegritySha256 } from "../../scripts/lib/snapshot-schema.mjs";

const ROOT = resolve(import.meta.dirname, "../..");

function source(required = true) {
  return { required, readable: true, complete: true, error: null };
}

function writeSnapshot({ legacy = false } = {}) {
  const directory = tempFixture("github-delivery-ship-gate-");
  const path = join(directory, "snapshot.json");
  const snapshot = {
    schemaVersion: 1,
    kind: "github-delivery/evidence-snapshot",
    capturedAt: "2026-08-01T00:00:00.000Z",
    repo: "Wibias/github-delivery",
    pr: 42,
    headOid: "head123",
    complete: true,
    incompleteReasons: [],
    sources: {
      pr: source(),
      changedFiles: source(),
      activeRules: source(),
      checkRuns: source(),
      statuses: source(),
      issueComments: source(),
      reviewComments: source(),
      reviews: source(),
      reviewThreads: source(),
      branchProtection: source(false),
      codeowners: source(false),
      codeownersErrors: source(false),
      policyGraphql: source(),
      workflowCoverage: source(),
      viewer: source(),
    },
    evidence: {
      ...(legacy ? {} : { runtimePolicies: [null, null] }),
      pullRequest: {
        number: 42,
        url: "https://github.com/Wibias/github-delivery/pull/42",
        baseRefName: "main",
        headRefOid: "head123",
        mergeStateStatus: "CLEAN",
        mergeable: "MERGEABLE",
        reviewDecision: "APPROVED",
        isDraft: false,
        reviewRequests: [],
        commits: [],
        stack: null,
      },
      changedFiles: [],
      branchProtection: null,
      activeRules: [],
      checks: { checkRuns: [], statuses: [] },
      feedback: {
        issueComments: [],
        reviewComments: [],
        reviews: [],
        reviewThreads: [],
      },
      codeowners: { path: null, text: null, errors: [] },
      policy: {
        branchProtectionRules: {
          pageInfo: { hasNextPage: false },
          nodes: [],
        },
        latestOpinionatedReviews: {
          pageInfo: { hasNextPage: false },
          nodes: [],
        },
        mergeQueue: { enabled: false, inQueue: false, entry: null },
      },
      workflowCoverage: {
        complete: true,
        scannedRef: "main",
        workflowFiles: 1,
        hasPullRequestTrigger: true,
        hasMergeGroupTrigger: false,
        warning: null,
      },
      viewer: { login: "Wibias" },
    },
  };
  const integritySha256 = snapshotIntegritySha256(snapshot);
  snapshot.snapshotId = integritySha256;
  snapshot.integritySha256 = integritySha256;
  writeFileSync(path, JSON.stringify(snapshot), "utf8");
  return path;
}

function runShipGate(snapshotPath, extraArgs = []) {
  return spawnSync(
    process.execPath,
    [
      join(ROOT, "scripts", "ship-gate.mjs"),
      "Wibias/github-delivery",
      "42",
      "--snapshot",
      snapshotPath,
      "--expected-head",
      "head123",
      "--max-age-seconds",
      "999999999",
      ...extraArgs,
    ],
    {
      cwd: ROOT,
      encoding: "utf8",
      env: { ...process.env, PATH: "" },
    },
  );
}

test("an integrity-valid replay with no runtime endpoints is blocked", () => {
  const result = runShipGate(writeSnapshot({ legacy: true }));
  assert.equal(result.status, 1, result.stderr);
  assert.ok(JSON.parse(result.stdout).blockers.includes("runtime:policy_endpoints_missing"));
});

test("ship-gate evaluates a sealed replay without treating it as authoritative ready", () => {
  const result = runShipGate(writeSnapshot());
  assert.equal(
    result.status,
    2,
    `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
  );
  const output = JSON.parse(result.stdout);
  assert.equal(output.decision, "unknown");
  assert.equal(output.replayDecision, "ready");
  assert.equal(output.authoritative, false);
  assert.equal(output.evidenceMode, "snapshot_replay");
  assert.ok(output.unknowns.includes("snapshot_replay_not_authoritative"));
  assert.match(output.snapshotId, /^[0-9a-f]{64}$/);
  assert.equal(output.mutationMode, "read-only");
  assert.equal(output.mutationProfile.actions.merge_pr.allowed, false);
  assert.equal(output.components.baseHealth.comparisonRequired, false);
  assert.deepEqual(Object.keys(output.components).sort(), [
    "baseHealth",
    "codeowners",
    "requiredChecks",
    "reviewPolicy",
    "reviewThreads",
    "wake",
  ]);
});

test("ship-gate rejects replay evidence that was modified after sealing", () => {
  const path = writeSnapshot();
  const snapshot = JSON.parse(readFileSync(path, "utf8"));
  snapshot.evidence.pullRequest.reviewDecision = "CHANGES_REQUESTED";
  writeFileSync(path, JSON.stringify(snapshot), "utf8");
  const result = runShipGate(path);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /snapshot_integrity_mismatch/);
  assert.equal(result.stdout, "");
});

test("ship-gate reports the selected mutation profile on a non-authoritative replay", () => {
  const result = runShipGate(writeSnapshot(), [
    "--mutation-mode",
    "maintainer",
  ]);
  assert.equal(result.status, 2, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.mutationMode, "maintainer");
  assert.equal(output.mutationProfile.actions.push_code.allowed, true);
  assert.equal(
    output.mutationProfile.actions.merge_pr.requiresExplicitInstruction,
    true,
  );
  assert.equal(output.authoritative, false);
});

test("ship-gate accepts routed read-only mode for the full-review workflow", () => {
  const result = runShipGate(writeSnapshot(), [
    "--mutation-mode",
    "read-only",
    "--workflow",
    "references/full-review-pr.md",
  ]);
  assert.equal(result.status, 2, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.mutationMode, "read-only");
  assert.equal(output.workflow, "references/full-review-pr.md");
  assert.equal(output.mutationProfile.actions.post_comment.allowed, false);
  assert.equal(output.authoritative, false);
});

test("ship-gate accepts routed review mode but keeps replay non-authoritative", () => {
  const result = runShipGate(writeSnapshot(), [
    "--mutation-mode",
    "review",
    "--workflow",
    "references/full-review-pr.md",
  ]);
  assert.equal(result.status, 2, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.mutationMode, "review");
  assert.equal(output.workflow, "references/full-review-pr.md");
  assert.equal(output.authoritative, false);
});

test("ship-gate fails closed on an unknown workflow", () => {
  const result = runShipGate(writeSnapshot(), [
    "--mutation-mode",
    "review",
    "--workflow",
    "references/unknown.md",
  ]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /unknown_workflow/);
});

function runCheckpointGate(workflow, extraArgs = []) {
  const snapshot = writeSnapshot();
  const checkpoint = snapshot + ".checkpoint.json";
  const controller = createDeliveryWorkflowController({
    workflow, repo: "Wibias/github-delivery", pr: 42, headSha: "head123",
    graph: { ROUTE: ["DONE"], DONE: [] }, startPhase: "ROUTE",
  });
  writeFileSync(checkpoint, JSON.stringify(controller.snapshot()), "utf8");
  return runShipGate(snapshot, ["--checkpoint", checkpoint, ...extraArgs]);
}

test("ship-gate binds a checkpoint ID to its reference without granting authority", () => {
  for (const args of [[], ["--workflow", "references/watch-pr.md"], ["--workflow", "watch-pr"]]) {
    const result = runCheckpointGate("watch-pr", args);
    assert.equal(result.status, 2, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.equal(output.workflow, "references/watch-pr.md");
    assert.equal(output.authoritative, false);
    assert.equal(output.mutationMode, "read-only");
    assert.equal(output.ready, false);
  }
});

test("ship-gate rejects mismatches, missing mode contracts and incompatible modes", () => {
  for (const [workflow, args, reason] of [
    ["status", ["--workflow", "watch-pr"], /controller_workflow_conflict/],
    ["status", ["--mutation-mode", "maintainer"], /mode_denied_by_workflow/],
    ["agent-brief", ["--workflow", "status"], /unknown_workflow/],
  ]) {
    const result = runCheckpointGate(workflow, args);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, reason);
  }
});

test("ship-gate accepts the short workflow IDs forwarded by ci-wait", () => {
  for (const [name, mode] of [["watch-pr", "read-only"], ["merge-pr", "maintainer"]]) {
    const result = runShipGate(writeSnapshot(), ["--workflow", name, "--mutation-mode", mode]);
    assert.equal(result.status, 2, result.stderr);
    const replay = JSON.parse(result.stdout);
    assert.equal(replay.authoritative, false);
    assert.equal(replay.mutationMode, mode);
  }
});
