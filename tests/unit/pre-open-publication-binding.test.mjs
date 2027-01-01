import { commentProof } from "../fixtures/comment-review-proof.mjs";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { buildCreatePrPublicationPlan } from "../../scripts/lib/create-pr-publication-plan.mjs";
import {
  assertPreOpenPublicationEvidence,
  createDeliveryWorkflowController,
  readDeliveryWorkflowCheckpoint,
  writeDeliveryWorkflowCheckpoint,
} from "../../scripts/lib/delivery-workflow-controller.mjs";
import { resolveDeliveryWorkflowProfile } from "../../scripts/lib/delivery-workflow-profiles.mjs";
import {
  executeMutationDocument,
  mutationOperationKey,
} from "../../scripts/lib/mutation-document-execution.mjs";
import {
  lockCreatePrPublicationPlanCheckpoint,
  prepareLockedPublication,
  reconcileMutationCheckpoint,
  mutationExecutionContextFromCheckpoint,
} from "../../scripts/lib/mutation-checkpoint.mjs";

const PRE_OPEN_GATE = fileURLToPath(
  new URL("../../scripts/pre-open-gate.mjs", import.meta.url),
);
const BASE = "a".repeat(40);
const HEAD = "b".repeat(40);
const NEXT_HEAD = "c".repeat(40);
const GRAPH = {
  PREOPEN_GATE: ["OPEN_PR"],
  OPEN_PR: ["DONE"],
  DONE: [],
};

function readyGate(overrides = {}) {
  return {
    decision: "ready",
    runtime: { version: 1, required: false },
    repo: "acme/widgets",
    baseRef: "dev",
    headRef: "task",
    baseRefOid: BASE,
    headRefOid: HEAD,
    diffIdentity: `sha256:${"d".repeat(64)}`,
    fileCount: 6,
    ...overrides,
  };
}

function controller(startPhase = "PREOPEN_GATE") {
  return createDeliveryWorkflowController({
    workflow: "create-pr-for-issue",
    repo: "acme/widgets",
    baseSha: BASE,
    headSha: HEAD,
    graph: GRAPH,
    startPhase,
  });
}

function hygienePasses(headSha = HEAD, baseSha = BASE) {
  return {
    noComments: { status: "done", headSha, recordedAt: 1, commentReview: commentProof({ headSha, baseSha }) },
    simplify: { status: "done", headSha, recordedAt: 1 },
  };
}

function completeHygiene(current) {
  const snapshot = current.snapshot();
  return createDeliveryWorkflowController({
    snapshot: { ...snapshot, hygienePasses: hygienePasses(snapshot.headSha, snapshot.baseSha) },
    graph: snapshot.graph,
  });
}

function publicationPlan(checkpoint, newTip = HEAD, options) {
  return buildCreatePrPublicationPlan({
    repo: "acme/widgets",
    remote: "origin",
    branch: "task",
    base: "dev",
    expectedRemoteTip: "absent",
    originalLocalTip: HEAD,
    newTip,
    title: "Fix task",
    body: "Refs #1",
    idempotencyKey: "issue-1-create-pr",
    checkpoint,
  }, options);
}

function pushRequest(newTip = HEAD) {
  return publicationPlan("checkpoint.json", newTip).requests[0];
}

function run(cwd, command, args) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, `${command} ${args.join(" ")}\n${result.stderr}\n${result.stdout}`);
  return String(result.stdout || "").trim();
}

function commit(cwd, message) {
  run(cwd, "git", ["add", "."]);
  run(cwd, "git", ["commit", "-m", message]);
  return run(cwd, "git", ["rev-parse", "HEAD"]);
}

test("create-PR workflow cannot enter publication without required pre-open completion", () => {
  const current = controller();
  assert.throws(
    () => current.transition("OPEN_PR"),
    /pre_open_hygiene_no_comments_missing/,
  );
});

test("blocked and mismatched pre-open evidence remain publication blockers", () => {
  const current = completeHygiene(controller());
  current.recordPreOpenGate(readyGate({ decision: "blocked" }));
  assert.throws(() => current.transition("OPEN_PR"), /pre_open_evidence_not_ready/);

  current.recordPreOpenGate(readyGate({ baseRefOid: NEXT_HEAD }));
  assert.throws(() => current.transition("OPEN_PR"), /pre_open_evidence_scope_mismatch/);

  current.recordPreOpenGate(readyGate());
  assert.equal(current.transition("OPEN_PR").phase, "OPEN_PR");
});

test("local-work create_pr binds the exact gate head when headRef is a SHA", () => {
  const snapshot = {
    schemaVersion: 1,
    kind: "github-delivery/workflow-controller",
    workflow: "create-pr-from-local-work",
    repo: "acme/widgets",
    baseSha: BASE,
    headSha: HEAD,
    preOpenGate: {
      decision: "ready",
      repo: "acme/widgets",
      baseRef: "dev",
      headRef: HEAD,
      baseSha: BASE,
      headSha: HEAD,
      diffIdentity: `sha256:${"d".repeat(64)}`,
      fileCount: 6,
      recordedAt: 1,
    },
  };
  const plan = publicationPlan("checkpoint.json");
  assert.throws(() => assertPreOpenPublicationEvidence(snapshot, plan.requests[1]), /runtime/);
  snapshot.preOpenGate.runtime = { version: 1, required: false };
  assert.doesNotThrow(() => assertPreOpenPublicationEvidence(snapshot, plan.requests[1]));

  const wrongBranchGate = {
    ...snapshot,
    preOpenGate: { ...snapshot.preOpenGate, headRef: "other-branch" },
  };
  assert.throws(
    () => assertPreOpenPublicationEvidence(wrongBranchGate, plan.requests[1]),
    /pre_open_evidence_scope_mismatch/,
  );
});

test("local-work post-publication phases authorize only the draft-state change", () => {
  const directory = mkdtempSync(join(tmpdir(), "github-delivery-draft-intent-"));
  const checkpoint = join(directory, "controller.json");
  try {
    for (const phase of ["REVIEW_FEEDBACK", "CI", "FINAL_GATE"]) {
      const initial = createDeliveryWorkflowController({
        workflow: "create-pr-from-local-work",
        repo: "acme/widgets",
        baseSha: BASE,
        headSha: HEAD,
        graph: {
          REVIEW_FEEDBACK: ["CI", "FINAL_GATE"],
          CI: ["FINAL_GATE"],
          FINAL_GATE: ["DONE"],
          DONE: [],
        },
        startPhase: phase,
      });
      writeDeliveryWorkflowCheckpoint(checkpoint, initial.snapshot());
      const draft = {
        schemaVersion: 1,
        action: "change_draft_state",
        mutationMode: "maintainer",
        repo: "acme/widgets",
        pr: 42,
        expectedHead: HEAD,
        ready: true,
      };
      assert.deepEqual(
        mutationExecutionContextFromCheckpoint({ path: checkpoint, request: draft }),
        {
          trustedWorkflowIntent: true,
          trustedExactTextConfirmation: false,
        },
      );
      assert.deepEqual(
        mutationExecutionContextFromCheckpoint({
          path: checkpoint,
          request: { ...draft, action: "close_pr" },
        }),
        {
          trustedWorkflowIntent: false,
          trustedExactTextConfirmation: false,
        },
      );
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("mutation boundary independently rejects missing, changed, or stale pre-open scope", () => {
  const directory = mkdtempSync(join(tmpdir(), "github-delivery-preopen-boundary-"));
  const checkpoint = join(directory, "controller.json");
  try {
    const missing = controller("OPEN_PR");
    writeDeliveryWorkflowCheckpoint(checkpoint, missing.snapshot());
    assert.throws(
      () => mutationExecutionContextFromCheckpoint({ path: checkpoint, request: pushRequest() }),
      /pre_open_hygiene_no_comments_missing/,
    );

    const current = completeHygiene(controller());
    current.recordPreOpenGate(readyGate());
    current.transition("OPEN_PR");
    writeDeliveryWorkflowCheckpoint(checkpoint, current.snapshot());
    lockCreatePrPublicationPlanCheckpoint({
      path: checkpoint,
      plan: publicationPlan(checkpoint),
    });
    assert.deepEqual(
      mutationExecutionContextFromCheckpoint({ path: checkpoint, request: pushRequest() }),
      {
        trustedWorkflowIntent: false,
        trustedExactTextConfirmation: false,
      },
    );
    assert.throws(
      () => mutationExecutionContextFromCheckpoint({
        path: checkpoint,
        request: pushRequest(NEXT_HEAD),
      }),
      /pre_open_evidence_scope_mismatch/,
    );

    current.updateRefs({ headSha: NEXT_HEAD });
    writeDeliveryWorkflowCheckpoint(checkpoint, current.snapshot());
    assert.throws(
      () => mutationExecutionContextFromCheckpoint({
        path: checkpoint,
        request: pushRequest(NEXT_HEAD),
      }),
      /pre_open_hygiene_no_comments_stale/,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("completed audit operation skips before pre-open execution context", () => {
  const request = pushRequest();
  let contextCalls = 0;
  let executionCalls = 0;
  const result = executeMutationDocument({
    document: request,
    execute: true,
    dependencies: {
      completedOperationKeys: [mutationOperationKey(request)],
      authorityRuntimeEnvironment: ({ env }) => env,
      executionContextForRequest() {
        contextCalls += 1;
        throw new Error("pre-open context must not run for an already completed operation");
      },
      planMutationWithAuthority() {
        throw new Error("planning must not run for an already completed operation");
      },
      mutationAuthorityRequired() {
        throw new Error("authority checks must not run for an already completed operation");
      },
      executeMutationWithAuthority() {
        executionCalls += 1;
        throw new Error("execution must not run for an already completed operation");
      },
    },
  });

  assert.equal(result.status, "already_applied");
  assert.equal(result.outcome, "already_completed");
  assert.equal(result.skipped, true);
  assert.equal(contextCalls, 0);
  assert.equal(executionCalls, 0);
});

test("wrong historical pre-open range blocks publication until the exact candidate reruns ready", () => {
  const directory = mkdtempSync(join(tmpdir(), "github-delivery-preopen-integration-"));
  const checkpoint = join(directory, "controller.json");
  try {
    run(directory, "git", ["init"]);
    run(directory, "git", ["config", "user.email", "test@example.com"]);
    run(directory, "git", ["config", "user.name", "github-delivery test"]);
    run(directory, "git", ["remote", "add", "origin", "https://github.com/acme/widgets.git"]);

    writeFileSync(join(directory, "README.md"), "root\n", "utf8");
    const root = commit(directory, "root");

    mkdirSync(join(directory, "docs"), { recursive: true });
    writeFileSync(join(directory, "docs", "history.md"), "older dev history\n", "utf8");
    const devBase = commit(directory, "dev history");

    for (let index = 1; index <= 6; index += 1) {
      writeFileSync(join(directory, "docs", `task-${index}.md`), `task ${index}\n`, "utf8");
    }
    const taskHead = commit(directory, "task candidate");

    const profile = resolveDeliveryWorkflowProfile("create-pr-for-issue");
    const initial = completeHygiene(createDeliveryWorkflowController({
      workflow: profile.workflow,
      repo: "acme/widgets",
      baseSha: devBase,
      headSha: taskHead,
      graph: profile.graph,
      startPhase: "PREOPEN_GATE",
    }));
    writeDeliveryWorkflowCheckpoint(checkpoint, initial.snapshot());

    const wrong = spawnSync(
      process.execPath,
      [PRE_OPEN_GATE, "acme/widgets", root, taskHead, "--checkpoint", checkpoint],
      { cwd: directory, encoding: "utf8" },
    );
    assert.equal(wrong.status, 0, wrong.stderr || wrong.stdout);
    const wrongSnapshot = readDeliveryWorkflowCheckpoint(checkpoint);
    assert.equal(wrongSnapshot.preOpenGate.decision, "ready");
    assert.equal(wrongSnapshot.preOpenGate.baseSha, root);
    assert.equal(wrongSnapshot.preOpenGate.headSha, taskHead);
    assert.equal(wrongSnapshot.preOpenGate.fileCount, 7);
    assert.match(wrongSnapshot.preOpenGate.diffIdentity, /^sha256:[0-9a-f]{64}$/);
    const wrongController = createDeliveryWorkflowController({
      snapshot: wrongSnapshot,
      graph: profile.graph,
    });
    assert.throws(
      () => wrongController.transition("OPEN_PR"),
      /pre_open_evidence_scope_mismatch/,
    );

    const corrected = spawnSync(
      process.execPath,
      [PRE_OPEN_GATE, "acme/widgets", devBase, taskHead, "--checkpoint", checkpoint],
      { cwd: directory, encoding: "utf8" },
    );
    assert.equal(corrected.status, 0, corrected.stderr || corrected.stdout);
    const correctedSnapshot = readDeliveryWorkflowCheckpoint(checkpoint);
    assert.equal(correctedSnapshot.preOpenGate.decision, "ready");
    assert.equal(correctedSnapshot.preOpenGate.baseSha, devBase);
    assert.equal(correctedSnapshot.preOpenGate.headSha, taskHead);
    assert.equal(correctedSnapshot.preOpenGate.fileCount, 6);
    assert.notEqual(
      correctedSnapshot.preOpenGate.diffIdentity,
      wrongSnapshot.preOpenGate.diffIdentity,
    );

    const correctedController = createDeliveryWorkflowController({
      snapshot: correctedSnapshot,
      graph: profile.graph,
    });
    assert.equal(correctedController.transition("OPEN_PR").phase, "OPEN_PR");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("tracking alias resolves once to the GitHub target branch and a remote SHA", () => {
  const directory = mkdtempSync(join(tmpdir(), "gd-tracking-ref-"));
  const remote = mkdtempSync(join(tmpdir(), "gd-tracking-remote-"));
  try {
    run(remote, "git", ["init", "--bare"]);
    run(directory, "git", ["init", "-b", "main"]);
    run(directory, "git", ["config", "user.email", "test@example.com"]);
    run(directory, "git", ["config", "user.name", "Delivery test"]);
    run(directory, "git", ["remote", "add", "origin", remote]);
    writeFileSync(join(directory, "README.md"), "root\n");
    const sha = commit(directory, "root");
    run(directory, "git", ["push", "origin", "main"]);
    writeFileSync(join(directory, "README.md"), "candidate\n");
    const head = commit(directory, "candidate");
    const checkpoint = join(directory, "checkpoint.json");
    const profile = resolveDeliveryWorkflowProfile("create-pr-from-local-work");
    writeDeliveryWorkflowCheckpoint(checkpoint, createDeliveryWorkflowController({
      workflow: profile.workflow, repo: "acme/widgets", headSha: head,
      graph: profile.graph, startPhase: "PREOPEN_GATE",
    }).snapshot());
    const invoke = (base) => spawnSync(process.execPath, [
      PRE_OPEN_GATE, "acme/widgets", base, head, "--checkpoint", checkpoint, "--compact",
    ], { cwd: directory, encoding: "utf8" });
    const output = invoke("origin/main");
    assert.equal(output.status, 0, output.stderr || output.stdout);
    assert.equal(JSON.parse(output.stdout).baseRef, "main");
    const saved = readDeliveryWorkflowCheckpoint(checkpoint);
    assert.equal(saved.preOpenGate.baseRef, "main");
    assert.equal(saved.baseSha, sha);
    assert.match(invoke(sha).stderr, /pre_open_remote_base_branch_required/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
    rmSync(remote, { recursive: true, force: true });
  }
});

test("same-plan retry consumes only the locked completed push and rechecks the PR", () => {
  const directory = mkdtempSync(join(tmpdir(), "gd-partial-publication-"));
  const checkpoint = join(directory, "controller.json");
  try {
    const current = completeHygiene(createDeliveryWorkflowController({
      workflow: "create-pr-from-local-work", repo: "acme/widgets", baseSha: BASE, headSha: HEAD,
      graph: GRAPH, startPhase: "PREOPEN_GATE",
    }));
    current.recordPreOpenGate(readyGate());
    current.transition("OPEN_PR");
    writeDeliveryWorkflowCheckpoint(checkpoint, current.snapshot());
    const plan = publicationPlan(checkpoint, HEAD, { verifyAfterPush: true });
    lockCreatePrPublicationPlanCheckpoint({ path: checkpoint, plan });
    const options = { path: checkpoint, requests: plan.requests };
    assert.deepEqual(prepareLockedPublication(options).completedOperationKeys, []);
    assert.throws(() => prepareLockedPublication({
      ...options, requests: plan.requests.toReversed(),
    }), /create_pr_publication_use_locked_plan/);
    const calls = [];
    let createAttempts = 0;
    const execute = () => executeMutationDocument({
      document: plan,
      execute: true,
      dependencies: {
        completedOperationKeys: prepareLockedPublication(options).completedOperationKeys,
        planMutationWithAuthority() {},
        mutationAuthorityRequired: () => false,
        beforeRequest: (request) => calls.push(request.action),
        executeMutationWithAuthority({ request }) {
          if (request.action === "create_pr" && createAttempts++ === 0) throw new Error("create interrupted");
          assert.equal(request.action !== "create_pr" || request.publishedHead.sha === HEAD, true);
          return { action: request.action, request, status: "succeeded" };
        },
        onReceipt: (output) => reconcileMutationCheckpoint({ path: checkpoint, output }),
      },
    });
    assert.equal(execute().partialFailure, true);
    const resumed = execute();
    assert.equal(resumed.partialFailure, false, JSON.stringify(resumed.results));
    assert.deepEqual(calls, ["push_code", "create_pr", "create_pr"]);
    const changed = structuredClone(plan.requests);
    changed[1].base = "other";
    assert.throws(() => prepareLockedPublication({ path: checkpoint, requests: changed }), /scope_mismatch/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("local push and draft need both the locked operation and controller intent before approval", t => {
  const directory = mkdtempSync(join(tmpdir(), "gd-local-approval-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "controller.json");
  const current = completeHygiene(createDeliveryWorkflowController({
    workflow: "create-pr-from-local-work", repo: "acme/widgets", baseSha: BASE, headSha: HEAD,
    graph: GRAPH, startPhase: "PREOPEN_GATE",
  }));
  current.recordPreOpenGate(readyGate());
  current.transition("OPEN_PR");
  writeDeliveryWorkflowCheckpoint(path, current.snapshot());
  const document = publicationPlan(path, HEAD, { verifyAfterPush: true });
  lockCreatePrPublicationPlanCheckpoint({ path, plan: document });
  const locked = prepareLockedPublication({ path, requests: document.requests });
  const approvals = [];
  const run = overrides => executeMutationDocument({
    document,
    execute: true,
    env: { GITHUB_DELIVERY_AUTHORITY_MODE: "high-assurance" },
    runner: () => assert.fail("no command before approval"),
    dependencies: {
      ...locked,
      executionContextForRequest: request => mutationExecutionContextFromCheckpoint({ path, request }),
      authorizeBatchSync(requests) {
        approvals.push(requests);
        throw new Error("approval_denied");
      },
      ...overrides,
    },
  });

  assert.throws(() => run({ executionContextForRequest: () => ({}) }), /explicit_instruction_required/);
  assert.throws(() => run({ lockedCreatePrKey: "other" }), /explicit_instruction_required/);
  assert.deepEqual(approvals, []);
  assert.throws(() => run(), /approval_denied/);
  assert.deepEqual(approvals, [document.requests]);
  assert.throws(() => run({ authorizeBatchSync: () => ({ grants: [] }) }), /grant_count_mismatch/);

  const snapshot = readDeliveryWorkflowCheckpoint(path);
  snapshot.mutationAuthorizations = snapshot.mutationAuthorizations.filter(
    entry => entry.operationKey !== locked.lockedCreatePrKey,
  );
  writeDeliveryWorkflowCheckpoint(path, snapshot);
  assert.throws(() => run(), /mutation_workflow_intent_operation_mismatch/);
  writeDeliveryWorkflowCheckpoint(path, { ...snapshot, phase: "PREOPEN_GATE" });
  assert.throws(() => run(), /pre_open_publication_phase_invalid/);
  assert.equal(approvals.length, 1);
});
