import { generateKeyPairSync, sign } from "node:crypto";
import { authorityScopeSha256 } from "../../scripts/lib/authority-scope.mjs";
import { executeMutationWithAuthority } from "../../scripts/lib/mutation-execution-context.mjs";
import { commentProof } from "../fixtures/comment-review-proof.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { buildCreatePrPublicationPlan } from "../../scripts/lib/create-pr-publication-plan.mjs";
import {
  assertCreatePrPublicationComplete,
  createPrPublicationPlanLock,
  createPrPublicationVerificationKey,
} from "../../scripts/lib/create-pr-publication-state.mjs";
import {
  createDeliveryWorkflowController,
  readDeliveryWorkflowCheckpoint,
  writeDeliveryWorkflowCheckpoint,
} from "../../scripts/lib/delivery-workflow-controller.mjs";
import { resolveDeliveryWorkflowProfile } from "../../scripts/lib/delivery-workflow-profiles.mjs";
import {
  lockCreatePrPublicationPlanCheckpoint,
  prepareLockedPublication,
  mutationExecutionContextFromCheckpoint,
  reconcileMutationCheckpoint,
  replanCreatePrPublicationPlanCheckpoint,
} from "../../scripts/lib/mutation-checkpoint.mjs";
import {
  preflightLifecycleMutation,
  validateLifecycleMutation,
  verifyPublishedHead,
  verifyLifecycleMutation,
} from "../../scripts/lib/lifecycle-mutations.mjs";
import { planLifecycleMutationRequest } from "../../scripts/lib/github-lifecycle-mutation-broker.mjs";
import { executeMutationDocument, mutationOperationKey, mutationReceiptCompleted } from "../../scripts/lib/mutation-document-execution.mjs";

const BASE = "a".repeat(40);
const HEAD = "b".repeat(40);
const MOVED = "c".repeat(40);
const REPO = "acme/widgets";
const BRANCH = "feature/widgets";
const BASE_REF = "main";
const PLANNER = fileURLToPath(
  new URL("../../scripts/create-pr-publication-plan.mjs", import.meta.url),
);

function hygienePasses() {
  return {
    noComments: { status: "done", headSha: HEAD, recordedAt: 1, commentReview: commentProof({ headSha: HEAD, repo: REPO }) },
    simplify: { status: "done", headSha: HEAD, recordedAt: 1 },
  };
}

function readyGate(overrides = {}) {
  return {
    decision: "ready",
    runtime: { version: 1, required: false },
    repo: REPO,
    baseRef: BASE_REF,
    headRef: BRANCH,
    baseRefOid: BASE,
    headRefOid: HEAD,
    diffIdentity: `sha256:${"d".repeat(64)}`,
    fileCount: 2,
    ...overrides,
  };
}

function checkpointSnapshot({ hygiene = true, gate = true, forceOpen = false, workflow = "create-pr-from-local-work" } = {}) {
  const profile = resolveDeliveryWorkflowProfile(workflow);
  const current = createDeliveryWorkflowController({
    workflow: profile.workflow,
    repo: REPO,
    baseSha: BASE,
    headSha: HEAD,
    graph: profile.graph,
    startPhase: forceOpen ? "OPEN_PR" : "PREOPEN_GATE",
    ...(hygiene ? { hygienePasses: hygienePasses() } : {}),
  });
  if (gate) current.recordPreOpenGate(readyGate());
  if (!forceOpen && hygiene && gate) current.transition("OPEN_PR");
  return current.snapshot();
}

function writeCheckpoint(directory, snapshot) {
  const path = join(directory, "controller.json");
  writeDeliveryWorkflowCheckpoint(path, snapshot);
  return path;
}

function withTemp(fn) {
  const directory = mkdtempSync(join(tmpdir(), "github-delivery-exact-head-"));
  try {
    return fn(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function exactPlan(checkpoint, overrides = {}) {
  return buildCreatePrPublicationPlan({
    publicationMode: "already-published",
    repo: REPO,
    remote: "origin",
    branch: BRANCH,
    base: BASE_REF,
    publishedSha: HEAD,
    title: "Fix widgets",
    body: "Body",
    idempotencyKey: "create-pr-feature-widgets",
    checkpoint,
    ...overrides,
  });
}

function pushPlan(checkpoint, overrides = {}, verifyAfterPush = false) {
  return buildCreatePrPublicationPlan({
    repo: REPO,
    remote: "origin",
    branch: BRANCH,
    base: BASE_REF,
    expectedRemoteTip: MOVED,
    originalLocalTip: HEAD,
    newTip: HEAD,
    title: "Fix widgets",
    body: "Body",
    idempotencyKey: "create-pr-feature-widgets",
    checkpoint,
    ...overrides,
  }, { verifyAfterPush });
}

function runner({
  branchSha = HEAD,
  baseSha = BASE,
  ancestry = "ahead",
  repoUrl = "https://github.com/acme/widgets.git",
  repoView = { full_name: REPO, html_url: "https://github.com/acme/widgets", ssh_url: "git@github.com:acme/widgets.git" },
  pulls = [],
  failRead = null,
  prHeadSha = HEAD,
  prBody = "Body",
} = {}) {
  return (command, args) => {
    const ok = (stdout) => ({ status: 0, stdout, stderr: "" });
    if (failRead && command === failRead.command && args.join(" ") === failRead.args) {
      throw new Error(failRead.message);
    }
    if (command === "git" && args[0] === "remote" && args[1] === "get-url") {
      return ok(`${repoUrl}\n`);
    }
    if (command === "gh" && args[0] === "api" && args[1] === "repos/acme/widgets") {
      return ok(JSON.stringify(repoView));
    }
    if (command === "git" && args[0] === "check-ref-format") return ok("");
    if (command === "git" && args[0] === "ls-remote") {
      const ref = String(args[3] || "");
      if (ref === `refs/heads/${BRANCH}`) {
        return ok(branchSha === "absent" ? "" : `${branchSha}\t${ref}\n`);
      }
      if (ref === `refs/heads/${BASE_REF}`) {
        return ok(baseSha === "absent" ? "" : `${baseSha}\t${ref}\n`);
      }
      throw new Error(`unexpected ls-remote ${ref}`);
    }
    if (command === "gh" && args[0] === "api") {
      if (args[1] === "user") return ok("agent");
      if (String(args[1]).includes("/pulls?state=all")) {
        return ok(JSON.stringify([[{ id: 42, number: 42, state: "open", draft: true, title: "Fix widgets", user: { login: "agent" }, html_url: "https://github.com/acme/widgets/pull/42", body: prBody,
          head: { ref: BRANCH, sha: prHeadSha, repo: { full_name: REPO } },
          base: { ref: BASE_REF, sha: BASE, repo: { full_name: REPO } } }]]));
      }
      if (String(args[1]).includes("/pulls?")) return ok(JSON.stringify([pulls]));
      if (String(args[1]).includes("/compare/")) return ok(`${ancestry}\n`);
    }
    throw new Error(`unexpected command: ${command} ${args.join(" ")}`);
  };
}

const forkRepo = "alice/widgets";
const forkUrl = "https://github.com/alice/widgets.git";
const forkOptions = { forkRepo, reviewedBase: BASE, expectedRemoteTip: "absent" };

function forkRunner({ login = "alice", parent = REPO, pushUrl = forkUrl, tip = "absent", base = BASE } = {}) {
  const fallback = runner({ branchSha: tip, repoUrl: forkUrl });
  return (cmd, args) => {
    const ok = stdout => ({ status: 0, stdout });
    if (cmd === "git" && args.includes("--push")) return ok(pushUrl);
    if (cmd === "gh" && args[1] === "user") return ok(login);
    if (cmd === "gh" && args[1] === "repos/" + forkRepo) return ok(JSON.stringify({
      fork: true, owner: { login: "alice" }, parent: { full_name: parent },
      permissions: { push: true }, full_name: forkRepo, clone_url: forkUrl,
    }));
    if (cmd === "gh" && args[1] === "repos/acme/widgets/branches/main") return ok(base);
    return fallback(cmd, args);
  };
}

test("fork publication keeps upstream scope and checks the actual push target and base", () => {
  const [push, create] = pushPlan("controller", forkOptions).requests;
  assert.equal(create.head, "alice:" + BRANCH);
  assert.equal(create.repo, REPO);
  assert.equal(create.headRepo, forkRepo);
  preflightLifecycleMutation({ request: push, runner: forkRunner() });
  assert.equal(verifyPublishedHead({ request: create, runner: forkRunner({ tip: HEAD }) }).baseSha, BASE);
  for (const [options, error] of [
    [{ login: "bob" }, /ownership/], [{ parent: "evil/widgets" }, /parent/],
    [{ pushUrl: forkUrl + "\nhttps://github.com/other/widgets.git" }, /remote_mismatch/],
    [{ base: MOVED }, /base_changed/], [{ tip: MOVED }, /expected_remote_tip_mismatch/],
  ]) assert.throws(() => preflightLifecycleMutation({ request: push, runner: forkRunner(options) }), error);
  assert.throws(() => verifyPublishedHead({ request: create, runner: forkRunner({ tip: MOVED }) }), /published_head_mismatch/);
});

test("replanning a failed push can only qualify its source; old receipts cannot transfer", () => withTemp(dir => {
  const path = writeCheckpoint(dir, checkpointSnapshot());
  const plan = opts => buildCreatePrPublicationPlan({
    repo: REPO, remote: "origin", branch: BRANCH, base: BASE_REF, expectedRemoteTip: "absent",
    newTip: HEAD, originalLocalTip: HEAD, body: "Body", title: "Test", idempotencyKey: "fork-test",
    checkpoint: path, ...opts,
  }, { verifyAfterPush: true });
  lockCreatePrPublicationPlanCheckpoint({ path, plan: plan({}) });
  const original = plan({}).requests[1];
  mutationExecutionContextFromCheckpoint({ path, request: original });
  const replan = opts => replanCreatePrPublicationPlanCheckpoint({
    path, plan: plan({ ...forkOptions, ...opts }), reason: "Wrong remote",
  });
  assert.throws(() => replan({ title: "Other" }), /scope_mismatch/);
  assert.throws(() => replan({ reviewedBase: MOVED }), /scope_mismatch/);
  assert.equal(replan({}).replannedFrom.reason, "Wrong remote");
  const draft = plan(forkOptions).requests[1];
  const context = request => mutationExecutionContextFromCheckpoint({ path, request });
  assert.throws(() => context(original), /publication_plan_mismatch/);
  assert.throws(() => context({ ...draft, title: "Not approved" }), /publication_plan_mismatch/);
  assert.equal(context(draft).trustedWorkflowIntent, true);
  assert.equal(context(draft).trustedWorkflowIntent, true);
  assert.throws(() => replan({ forkRepo: "bob/widgets" }), /scope_mismatch/);
}));

test("fork draft verification rejects different head owners, non-drafts and missing markers", () => {
  const request = { ...pushPlan("controller", forkOptions).requests[1], idempotencyMarker: "marker", body: "Body marker" };
  const row = { id: 42, number: 42, title: request.title, user: { login: "agent" }, html_url: "https://github.com/acme/widgets/pull/42", state: "open", draft: true, body: "Body marker", base: { ref: BASE_REF, repo: { full_name: REPO } },
    head: { ref: BRANCH, sha: HEAD, repo: { full_name: forkRepo } } };
  const verify = overrides => verifyLifecycleMutation({ request,
    runner: (_command, args) => ({ status: 0, stdout: args[1] === "user" ? "agent" : JSON.stringify([[{ ...row, ...overrides }]]) }) });
  assert.equal(verify({}).headRefOid, HEAD);
  for (const mismatch of [{ draft: false }, { body: "Body" }, { head: { ...row.head, repo: { full_name: REPO } } }]) {
    assert.throws(() => verify(mismatch), /create_pr_verification_failed/);
  }
});

function duplicatePull() {
  return {
    number: 391,
    html_url: "https://github.com/acme/widgets/pull/391",
    state: "open",
    head: { ref: BRANCH, repo: { full_name: REPO } },
    base: { ref: BASE_REF, repo: { full_name: REPO } },
  };
}

test("already-published plan contains no push and verifies the exact remote head", () => {
  withTemp((directory) => {
    const path = writeCheckpoint(directory, checkpointSnapshot());
    const plan = exactPlan(path);
    assert.deepEqual(plan.requests.map((entry) => entry.action), ["create_pr"]);
    const lock = lockCreatePrPublicationPlanCheckpoint({ path, plan });
    assert.equal(lock.mode, "already-published");
    assert.equal(lock.operationKeys.push_code, undefined);
    assert.equal(lock.headSha, HEAD);
    assert.equal(lock.verificationKey, createPrPublicationVerificationKey(lock));

    const create = plan.requests[0];
    assert.doesNotThrow(() => validateLifecycleMutation(create));
    const verification = verifyPublishedHead({ request: create, runner: runner() });
    assert.equal(verification.sha, HEAD);
    assert.equal(verification.observedSha, HEAD);
    assert.equal(verification.baseSha, BASE);
    assert.equal(verification.ancestry, "ahead");
    const preflight = preflightLifecycleMutation({ request: create, runner: runner() });
    assert.equal(preflight.publishedHead.observedSha, HEAD);
    assert.equal(preflight.state, "none");
  });
});

test("absent, moved, or non-descendant remote fails closed", () => {
  withTemp((directory) => {
    const path = writeCheckpoint(directory, checkpointSnapshot());
    const create = exactPlan(path).requests[0];
    assert.throws(
      () => verifyPublishedHead({ request: create, runner: runner({ branchSha: "absent" }) }),
      /published_head_branch_absent/,
    );
    assert.throws(
      () => verifyPublishedHead({ request: create, runner: runner({ branchSha: MOVED }) }),
      /published_head_mismatch/,
    );
    assert.throws(
      () => verifyPublishedHead({ request: create, runner: runner({ ancestry: "behind" }) }),
      /published_head_not_descendant/,
    );
    assert.throws(
      () => verifyPublishedHead({ request: create, runner: runner({ baseSha: "absent" }) }),
      /published_head_base_absent/,
    );
    assert.throws(
      () => verifyPublishedHead({
        request: create,
        runner: runner({ repoView: { full_name: REPO, html_url: "https://github.com/other/widgets", ssh_url: "" } }),
      }),
      /push_repo_identity_mismatch/,
    );
    assert.throws(
      () => verifyPublishedHead({
        request: create,
        runner: runner({ failRead: { command: "git", args: "ls-remote --heads origin refs/heads/feature/widgets", message: "read failed" } }),
      }),
      /read failed/,
    );
  });
});

test("already-published execution rejects push, wrong repo, wrong base, and stale head", () => {
  withTemp((directory) => {
    const path = writeCheckpoint(directory, checkpointSnapshot());
    const plan = exactPlan(path);
    lockCreatePrPublicationPlanCheckpoint({ path, plan });
    const create = plan.requests[0];
    assert.throws(
      () => mutationExecutionContextFromCheckpoint({ path, request: pushPlan(path).requests[0] }),
      /create_pr_publication_plan_mismatch/,
    );
    assert.throws(
      () => mutationExecutionContextFromCheckpoint({ path, request: { ...create, repo: "other/widgets" } }),
      /mutation_checkpoint_repo_mismatch/,
    );
    assert.throws(
      () => mutationExecutionContextFromCheckpoint({ path, request: { ...create, base: "develop" } }),
      /pre_open_evidence_scope_mismatch/,
    );
    assert.throws(
      () => mutationExecutionContextFromCheckpoint({ path, request: { ...create, publishedHead: { ...create.publishedHead, sha: MOVED } } }),
      /pre_open_evidence_scope_mismatch/,
    );
    assert.throws(
      () => mutationExecutionContextFromCheckpoint({ path, request: { ...create, title: "Different effect" } }),
      /create_pr_publication_plan_mismatch/,
    );

    const snapshot = readDeliveryWorkflowCheckpoint(path);
    snapshot.headSha = MOVED;
    writeDeliveryWorkflowCheckpoint(path, snapshot);
    assert.throws(
      () => mutationExecutionContextFromCheckpoint({ path, request: create }),
      /pre_open_hygiene_no_comments_stale/,
    );
  });
});

test("missing hygiene, pre-open evidence, or authority blocks exact-head publication", () => {
  withTemp((directory) => {
    const noHygiene = writeCheckpoint(directory, checkpointSnapshot({ hygiene: false, gate: false, forceOpen: true }));
    const plan = exactPlan(noHygiene);
    lockCreatePrPublicationPlanCheckpoint({ path: noHygiene, plan });
    assert.throws(
      () => mutationExecutionContextFromCheckpoint({ path: noHygiene, request: plan.requests[0] }),
      /pre_open_hygiene_no_comments_missing/,
    );
  });
  withTemp((directory) => {
    const noGate = writeCheckpoint(directory, checkpointSnapshot({ gate: false, forceOpen: true }));
    const plan = exactPlan(noGate);
    lockCreatePrPublicationPlanCheckpoint({ path: noGate, plan });
    assert.throws(
      () => mutationExecutionContextFromCheckpoint({ path: noGate, request: plan.requests[0] }),
      /pre_open_evidence_missing/,
    );
  });
  withTemp((directory) => {
    const path = writeCheckpoint(directory, checkpointSnapshot());
    const create = exactPlan(path).requests[0];
    assert.throws(
      () => planLifecycleMutationRequest({ ...create, mutationMode: "read-only", explicitInstruction: false }),
      /mutation_denied:mode_denied/,
    );
    assert.doesNotThrow(
      () => planLifecycleMutationRequest({ ...create, mutationMode: "maintainer", explicitInstruction: true }),
    );
  });
});

test("post-create verification binds the PR head to the candidate SHA", () => {
  withTemp((directory) => {
    const path = writeCheckpoint(directory, checkpointSnapshot());
    const create = exactPlan(path).requests[0];
    const verification = verifyLifecycleMutation({ request: create, runner: runner() });
    assert.equal(verification.headRefOid, HEAD);
    assert.equal(verification.body, "Body");
    assert.throws(
      () => verifyLifecycleMutation({ request: create, runner: runner({ prHeadSha: MOVED }) }),
      /create_pr_head_mismatch/,
    );
  });
});

test("draft-only and exact-head duplicate prevention stay enforced", () => {
  withTemp((directory) => {
    const path = writeCheckpoint(directory, checkpointSnapshot());
    assert.throws(
      () => exactPlan(path, { draft: false }),
      /create_pr_publication_plan_draft_only/,
    );
    const plan = exactPlan(path);
    assert.throws(
      () => createPrPublicationPlanLock({
        ...plan,
        requests: [{ ...plan.requests[0], draft: false }],
      }, { headSha: HEAD }),
      /create_pr_publication_plan_draft_only/,
    );
    assert.throws(
      () => preflightLifecycleMutation({ request: plan.requests[0], runner: runner({ pulls: [duplicatePull()] }) }),
      /create_pr_existing:391/,
    );
  });
});

test("controller records a plan-bound verification receipt and completes publication", () => {
  withTemp((directory) => {
    const path = writeCheckpoint(directory, checkpointSnapshot());
    const plan = exactPlan(path);
    const lock = lockCreatePrPublicationPlanCheckpoint({ path, plan });
    const create = plan.requests[0];
    const verification = verifyPublishedHead({ request: create, runner: runner() });
    assert.deepEqual(
      mutationExecutionContextFromCheckpoint({ path, request: create }),
      { trustedWorkflowIntent: true, trustedExactTextConfirmation: false },
    );
    reconcileMutationCheckpoint({
      path,
      output: {
        action: "create_pr",
        request: create,
        status: "succeeded",
        operationKey: mutationOperationKey(create),
        verification: { number: 391, url: "https://github.com/acme/widgets/pull/391" },
        publishedHeadVerification: verification,
      },
    });
    const snapshot = readDeliveryWorkflowCheckpoint(path);
    assert.equal(snapshot.publicationReceipts.create_pr.status, "succeeded");
    assert.equal(snapshot.publicationReceipts.published_head.operationKey, lock.verificationKey);
    assert.equal(snapshot.publicationReceipts.published_head.verification.sha, HEAD);
    assert.doesNotThrow(() => assertCreatePrPublicationComplete(snapshot));
    const resumed = createDeliveryWorkflowController({ snapshot, graph: snapshot.graph });
    assert.equal(resumed.transition("REVIEW_FEEDBACK").phase, "REVIEW_FEEDBACK");
  });
});

test("forged or stale verification receipts never complete publication", () => {
  withTemp((directory) => {
    const path = writeCheckpoint(directory, checkpointSnapshot());
    const plan = exactPlan(path);
    lockCreatePrPublicationPlanCheckpoint({ path, plan });
    const create = plan.requests[0];
    const verification = verifyPublishedHead({ request: create, runner: runner() });
    reconcileMutationCheckpoint({
      path,
      output: {
        action: "create_pr",
        request: create,
        status: "succeeded",
        operationKey: mutationOperationKey(create),
        publishedHeadVerification: { ...verification, sha: MOVED, repo: "other/widgets" },
      },
    });
    let snapshot = readDeliveryWorkflowCheckpoint(path);
    assert.equal(snapshot.publicationReceipts.published_head, undefined);
    assert.throws(() => assertCreatePrPublicationComplete(snapshot), /create_pr_publication_incomplete/);

    snapshot.publicationReceipts.published_head = {
      action: "published_head",
      operationKey: `published-head:${"e".repeat(64)}`,
      status: "succeeded",
      recordedAt: 1,
      verification,
    };
    writeDeliveryWorkflowCheckpoint(path, snapshot);
    snapshot = readDeliveryWorkflowCheckpoint(path);
    assert.throws(() => assertCreatePrPublicationComplete(snapshot), /create_pr_publication_incomplete/);
  });
});

test("old push-mode publication lock and receipts keep working", () => {
  withTemp((directory) => {
    const path = writeCheckpoint(directory, checkpointSnapshot());
    const plan = pushPlan(path);
    const lock = lockCreatePrPublicationPlanCheckpoint({ path, plan });
    assert.equal(lock.mode, "push");
    assert.ok(lock.operationKeys.push_code);
    assert.doesNotThrow(
      () => mutationExecutionContextFromCheckpoint({ path, request: plan.requests[0] }),
    );
    reconcileMutationCheckpoint({
      path,
      output: {
        action: "push_code",
        request: plan.requests[0],
        status: "succeeded",
        operationKey: mutationOperationKey(plan.requests[0]),
      },
    });
    let snapshot = readDeliveryWorkflowCheckpoint(path);
    assert.equal(snapshot.publicationReceipts.push_code.status, "succeeded");
    assert.throws(() => assertCreatePrPublicationComplete(snapshot), /create_pr_publication_incomplete/);
    reconcileMutationCheckpoint({
      path,
      output: {
        action: "create_pr",
        request: plan.requests[1],
        status: "succeeded",
        operationKey: mutationOperationKey(plan.requests[1]),
        verification: { number: 391, url: "https://github.com/acme/widgets/pull/391" },
      },
    });
    snapshot = readDeliveryWorkflowCheckpoint(path);
    assert.doesNotThrow(() => assertCreatePrPublicationComplete(snapshot));
  });
});

test("existing push lock can be replanned explicitly to already-published", () => {
  withTemp((directory) => {
    const path = writeCheckpoint(directory, checkpointSnapshot());
    const old = pushPlan(path);
    lockCreatePrPublicationPlanCheckpoint({ path, plan: old });
    const nextPlan = exactPlan(path);
    const replanned = replanCreatePrPublicationPlanCheckpoint({
      path,
      plan: nextPlan,
      reason: "remote branch already contains the exact candidate",
      now: () => 1234,
    });
    assert.equal(replanned.mode, "already-published");
    assert.equal(replanned.headSha, HEAD);
    assert.equal(replanned.replannedFrom.mode, "push");
    assert.equal(replanned.replannedFrom.pushOperationKey, mutationOperationKey(old.requests[0]));
    assert.equal(replanned.replannedFrom.createPrOperationKey, mutationOperationKey(old.requests[1]));
    assert.equal(replanned.replannedFrom.reason, "remote branch already contains the exact candidate");
    assert.deepEqual(readDeliveryWorkflowCheckpoint(path).publicationReceipts, {});

    const again = replanCreatePrPublicationPlanCheckpoint({
      path,
      plan: nextPlan,
      reason: "repeat",
      now: () => 1234,
    });
    assert.equal(again.verificationKey, replanned.verificationKey);
  });
});

test("replan rejects missing reason, missing evidence, receipts, and changed effects", () => {
  withTemp((directory) => {
    const noGatePath = writeCheckpoint(directory, checkpointSnapshot({ gate: false, forceOpen: true }));
    lockCreatePrPublicationPlanCheckpoint({ path: noGatePath, plan: pushPlan(noGatePath) });
    assert.throws(
      () => replanCreatePrPublicationPlanCheckpoint({
        path: noGatePath,
        plan: exactPlan(noGatePath),
        reason: "remote exact",
      }),
      /create_pr_publication_replan_evidence_missing/,
    );
  });
  withTemp((directory) => {
    const path = writeCheckpoint(directory, checkpointSnapshot());
    const old = pushPlan(path);
    lockCreatePrPublicationPlanCheckpoint({ path, plan: old });
    assert.throws(
      () => replanCreatePrPublicationPlanCheckpoint({ path, plan: exactPlan(path), reason: "" }),
      /create_pr_publication_replan_reason_required/,
    );
    assert.throws(
      () => replanCreatePrPublicationPlanCheckpoint({ path, plan: pushPlan(path), reason: "same mode" }),
      /create_pr_publication_replan_mode_invalid/,
    );
    reconcileMutationCheckpoint({
      path,
      output: {
        action: "push_code",
        request: old.requests[0],
        status: "succeeded",
        operationKey: mutationOperationKey(old.requests[0]),
      },
    });
    assert.throws(
      () => replanCreatePrPublicationPlanCheckpoint({ path, plan: exactPlan(path), reason: "after push" }),
      /create_pr_publication_replan_receipts_present/,
    );
  });
});

test("issue replan keeps the reviewed branch and push remote", () => withTemp(directory => {
  const snapshot = checkpointSnapshot({ workflow: "create-pr-for-issue" });
  const path = writeCheckpoint(directory, snapshot);
  lockCreatePrPublicationPlanCheckpoint({ path, plan: pushPlan(path) });
  const replan = overrides => replanCreatePrPublicationPlanCheckpoint({
    path, plan: exactPlan(path, overrides), reason: "remote exact",
  });
  const locked = readDeliveryWorkflowCheckpoint(path);
  const legacy = structuredClone(locked);
  delete legacy.publicationPlan.pushRemote;
  writeDeliveryWorkflowCheckpoint(path, legacy);
  assert.throws(() => replan({}), /scope_mismatch/);
  writeDeliveryWorkflowCheckpoint(path, {
    ...locked, preOpenGate: { ...locked.preOpenGate, headRef: HEAD },
  });
  assert.throws(() => replan({}), /pre_open_evidence_scope_mismatch/);
  writeDeliveryWorkflowCheckpoint(path, locked);
  assert.throws(() => replan({ remote: "other" }), /scope_mismatch/);
  assert.throws(() => replan({ title: "Changed" }), /scope_mismatch/);
  assert.equal(replan({}).mode, "already-published");
}));

test("exact-head replan rejects changed evidence or draft identity without replacing the lock", () => withTemp(directory => {
  const snapshot = checkpointSnapshot();
  snapshot.preOpenGate.headRef = HEAD;
  const path = writeCheckpoint(directory, snapshot);
  lockCreatePrPublicationPlanCheckpoint({ path, plan: pushPlan(path, {}, true) });
  const locked = readDeliveryWorkflowCheckpoint(path);
  const replan = plan => replanCreatePrPublicationPlanCheckpoint({ path, plan, reason: "remote exact" });
  for (const change of [
    { branch: "other" }, { remote: "other" }, { base: "other" }, { publishedSha: MOVED },
    { title: "Changed" }, { body: "Changed" }, { idempotencyKey: "another" }, { repo: "other/widgets" },
  ]) {
    assert.throws(() => replan(exactPlan(path, change)), /mismatch/);
    assert.deepEqual(readDeliveryWorkflowCheckpoint(path), locked);
  }
  for (const field of ["actor", "idempotencyMarker"]) {
    const plan = exactPlan(path);
    plan.requests[0][field] = "other";
    assert.throws(() => replan(plan), /scope_mismatch/);
  }
  for (const change of [{ headRef: MOVED }, { headRef: "other" }, { headRef: "" }, { baseSha: MOVED }]) {
    const changed = { ...locked, preOpenGate: { ...locked.preOpenGate, ...change } };
    writeDeliveryWorkflowCheckpoint(path, changed);
    assert.throws(() => replan(exactPlan(path)), /mismatch/);
    assert.deepEqual(readDeliveryWorkflowCheckpoint(path), changed);
  }
}));

test("planner CLI applies the explicit replan transition", () => {
  withTemp((directory) => {
    const current = checkpointSnapshot();
    current.preOpenGate.headRef = HEAD;
    const path = writeCheckpoint(directory, current);
    lockCreatePrPublicationPlanCheckpoint({ path, plan: pushPlan(path, {}, true) });
    const input = join(directory, "plan.json");
    writeFileSync(input, JSON.stringify({
      publicationMode: "already-published",
      repo: REPO,
      remote: "origin",
      branch: BRANCH,
      base: BASE_REF,
      publishedSha: HEAD,
      title: "Fix widgets",
      body: "Body",
      idempotencyKey: "create-pr-feature-widgets",
      checkpoint: path,
    }), "utf8");
    const result = spawnSync(
      process.execPath,
      [PLANNER, "--input", input, "--replan", "--reason", "remote exact"],
      { cwd: process.cwd(), encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const snapshot = readDeliveryWorkflowCheckpoint(path);
    assert.equal(snapshot.publicationPlan.mode, "already-published");
    assert.equal(snapshot.publicationPlan.replannedFrom.reason, "remote exact");
  });
});

test("already-published lock rejects different effects through the same replan path", () => {
  withTemp((directory) => {
    const path = writeCheckpoint(directory, checkpointSnapshot());
    const old = pushPlan(path);
    lockCreatePrPublicationPlanCheckpoint({ path, plan: old });
    replanCreatePrPublicationPlanCheckpoint({
      path,
      plan: exactPlan(path),
      reason: "remote exact",
    });
    assert.throws(
      () => replanCreatePrPublicationPlanCheckpoint({
        path,
        plan: exactPlan(path, { title: "Different effect" }),
        reason: "different",
      }),
      /create_pr_publication_plan_already_locked/,
    );
    assert.throws(
      () => lockCreatePrPublicationPlanCheckpoint({
        path,
        plan: exactPlan(path, { title: "Different effect" }),
      }),
      /create_pr_publication_plan_already_locked/,
    );
  });
});



test("same-repo REST readback requires one exact open draft across all pages", () => {
  const request = { ...exactPlan("controller").requests[0], idempotencyMarker: "marker", body: "Body marker" };
  const row = { id: 42, number: 42, title: request.title, user: { login: "agent" }, html_url: "https://github.com/acme/widgets/pull/42", state: "open", draft: true, body: "Body marker", head: { ref: BRANCH, sha: HEAD, repo: { full_name: REPO } },
    base: { ref: BASE_REF, repo: { full_name: REPO } }, html_url: "https://github.com/acme/widgets/pull/42" };
  const verify = payload => verifyLifecycleMutation({ request, runner(command, args) {
    assert.equal(command, "gh"); assert.equal(args[0], "api");
    if (args[1] === "user") return { status: 0, stdout: "agent" };
    assert.ok(args[1].includes("state=all&per_page=100&head=acme%3Afeature%2Fwidgets"));
    assert.ok(args.includes("--paginate")); assert.ok(args.includes("--slurp"));
    return { status: 0, stdout: JSON.stringify(payload) };
  }});
  assert.equal(verify([[],[row]]).headRefOid, HEAD);
  for (const wrong of [
    [[row], [row]], [[{ ...row, state: "closed" }]], [[{ ...row, draft: false }]], [[{ ...row, draft: undefined }]], [[{ ...row, title: "changed" }]], [[{ ...row, user: { login: "other" } }]], [[null, row]], [[{ ...row, id: undefined }]],
    [[{ ...row, base: { ...row.base, ref: "other" } }]], [[{ ...row, base: { ...row.base, repo: { full_name: "other/widgets" } } }]],
    [[{ ...row, head: { ...row.head, repo: { full_name: "other/widgets" } } }]],
    [[{ ...row, head: { ...row.head, sha: MOVED } }]], [[{ ...row, head: { ...row.head, sha: undefined } }]], [[{ ...row, body: "Body without expected token" }]], [row], {},
  ]) assert.throws(() => verify(wrong), /create_pr_(verification|head_mismatch|observed_head)|published_markdown_malformed/);
});

test("locked local OPEN_PR preflights intent but only a scoped grant can create the draft", () => {
  withTemp((directory) => {
    const path = writeCheckpoint(directory, checkpointSnapshot());
    const document = exactPlan(path);
    lockCreatePrPublicationPlanCheckpoint({ path, plan: document });
    const original = structuredClone(document.requests);
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const now = Math.floor(Date.now() / 1000);
    const events = [];
    let body;
    function run(overrides = {}, plan = document, { edit = text => text, existing, response, prHeadSha } = {}) {
      events.length = 0;
      body = existing;
      const locked = prepareLockedPublication({ path, requests: plan.requests });
      return executeMutationDocument({
        document: plan,
        execute: true,
        env: {
          GITHUB_DELIVERY_AUTHORITY_MODE: "high-assurance",
          GITHUB_DELIVERY_AUTHORITY_TRUST_STORE: "test-store.json",
        },
        readFile: () => JSON.stringify(publicKey.export({ type: "spki", format: "pem" })),
        runner(command, args, options) {
          if (command === "gh" && args[1] === "repos/acme/widgets/pulls" && args.includes("POST")) {
            events.push("write");
            body = edit(JSON.parse(options.input).body);
            return response ?? { status: 0, stdout: "https://github.com/acme/widgets/pull/42" };
          }
          if (!body && String(args[1]).includes("/pulls?state=all")) return { status: 0, stdout: "[[]]" };
          return runner({ prBody: body, prHeadSha })(command, args);
        },
        dependencies: {
          ...locked,
          executionContextForRequest: request => mutationExecutionContextFromCheckpoint({ path, request }),
          authorizeBatchSync(requests) {
            events.push("authorize");
            assert.deepEqual(requests, original);
            const payload = {
              version: 1, aud: "github-delivery", repo: REPO, action: "create_pr", resource: {},
              scopeSha256: authorityScopeSha256(requests[0]), maxMutationMode: "maintainer",
              explicitInstruction: true, issuedAt: now, expiresAt: now + 120,
              nonce: "draft-test", redemption: "required", ...overrides,
            };
            const signed = "gd1." + Buffer.from(JSON.stringify(payload)).toString("base64url");
            const signature = sign(null, Buffer.from(signed), privateKey).toString("base64url");
            return { grants: [{ operation: 0, token: signed + "." + signature }] };
          },
          executeMutationWithAuthority(options) {
            return executeMutationWithAuthority({
              ...options,
              redeemer({ nonce }) {
                events.push("redeem");
                return { status: "consumed", nonce, consumedAt: now };
              },
            });
          },
        },
      });
    }

    const result = run();
    assert.equal(result.partialFailure, false, JSON.stringify(result.results));
    assert.deepEqual(events, ["authorize", "redeem", "write"]);
    assert.equal(result.results[0].authority.verified, true);
    assert.equal(result.results[0].operationKey, mutationOperationKey(original[0]));
    assert.deepEqual(document.requests, original);
    assert.equal(result.results[0].status, "succeeded");
    const suffix = "\n\n---\nClaude Code session [fixture](https://example.invalid/session)";
    for (const [edit, drift] of [
      [text => text + suffix, "appended_text"],
      [text => text + "\nUnauthorized footer", "appended_text"],
      [text => text.replace("Body", "Unauthorized edit"), "changed_body"],
    ]) {
      const failed = run({}, document, { edit });
      assert.equal(failed.partialFailure, true);
      assert.deepEqual(events, ["authorize", "redeem", "write"]);
      const receipt = failed.results[0];
      assert.equal(receipt.status, "failed");
      assert.equal(mutationReceiptCompleted(receipt), false);
      assert.deepEqual(receipt.postcondition, {
        creation: "created", failed: "body_mismatch", drift, retryable: false,
        number: 42, url: "https://github.com/acme/widgets/pull/42", draft: true,
        head: BRANCH, headSha: HEAD, base: BASE_REF, baseSha: BASE,
      }, receipt.error);
      assert.ok(!JSON.stringify(receipt).includes("Unauthorized"));
      const lookup = run({}, document, { existing: body });
      assert.equal(lookup.results[0].postcondition.creation, "existing");
      assert.equal(lookup.results[0].status, "failed");
      assert.ok(!events.includes("write"));
    }
    for (const options of [
      { edit: () => "missing marker" },
      { edit: text => text + suffix, prHeadSha: MOVED },
      { edit: text => text + suffix, response: { status: 0, stdout: "https://github.com/acme/widgets/pull/43" } },
      { response: { status: null, signal: "SIGTERM" } },
    ]) {
      const failure = run({}, document, options).results[0];
      assert.equal(failure.status, "failed");
      assert.equal(failure.postcondition, undefined);
      assert.equal(events.filter(event => event === "write").length, 1);
    }
    for (const [claims, reason] of [
      [{ explicitInstruction: false }, /explicit_instruction_required/],
      [{ expiresAt: now - 60, issuedAt: now - 120 }, /expired/],
      [{ scopeSha256: "0".repeat(64) }, /scope_mismatch/],
      [{ scopeSha256: undefined }, /scope_hash_missing/],
    ]) {
      assert.match(run(claims).results[0].error, reason);
      assert.deepEqual(events, ["authorize"]);
    }
    for (const edit of [
      { action: "push_code" }, { head: "other" }, { repo: "other/widgets" }, { title: "Changed" },
      { explicitInstruction: true, trustedWorkflowIntent: true },
    ]) {
      assert.throws(() => run({}, { requests: [{ ...original[0], ...edit }] }), /publication|pre_open/);
      assert.deepEqual(events, []);
    }
  });
});

function successorSnapshot() {
  const fresh = checkpointSnapshot();
  fresh.headSha = MOVED;
  fresh.preOpenGate.headSha = MOVED;
  fresh.preOpenGate.diffIdentity = "sha256:" + "e".repeat(64);
  for (const pass of Object.values(fresh.hygienePasses)) pass.headSha = MOVED;
  fresh.hygienePasses.noComments.commentReview = commentProof({ headSha: MOVED, runId: "fresh" });
  return fresh;
}

test("only a typed pre-write divergence can bind one fresh reviewed successor", async () => {
  const { recordDivergence, lockSuccessor, startSuccessor } = await import("../../scripts/lib/publication-recovery.mjs");
  withTemp(directory => {
    const path = writeCheckpoint(directory, checkpointSnapshot());
    const plan = pushPlan(path, {}, true);
    lockCreatePrPublicationPlanCheckpoint({ path, plan });
    const [push, create] = plan.requests;
    const success = { action: "push_code", executed: true, verification: HEAD, status: "succeeded", operationKey: mutationOperationKey(push) };
    reconcileMutationCheckpoint({ path, output: success });
    const failed = { action: "create_pr", operationKey: mutationOperationKey(create), status: "failed" };
    const nextPath = join(directory, "fresh.json");
    writeDeliveryWorkflowCheckpoint(nextPath, successorSnapshot());
    const next = pushPlan(nextPath, { expectedRemoteTip: HEAD, originalLocalTip: MOVED,
      newTip: MOVED, idempotencyKey: "fresh" }, true);
    const lock = (candidate = next) => lockSuccessor({ previous: plan, plan: candidate });
    const record = error => recordDivergence({ path, requests: plan.requests, success, failed, error });
    record(new Error("published_head_not_descendant: diverged"));
    assert.throws(() => lock(), /recovery/);
    assert.throws(() => verifyPublishedHead({ request: create, runner: runner({ ancestry: "diverged" }) }),
      error => { record(error); return true; });
    assert.throws(() => prepareLockedPublication({ path, requests: plan.requests }), /recovery/);
    const sealed = readDeliveryWorkflowCheckpoint(path);
    for (const phase of ["post_write", "unknown", undefined]) {
      const invalid = structuredClone(sealed);
      invalid.publicationRecovery.phase = phase;
      writeDeliveryWorkflowCheckpoint(path, invalid);
      assert.throws(() => lock(), /recovery/);
    }
    const invalid = structuredClone(sealed);
    invalid.publicationReceipts.push_code.operationKey = "wrong-operation";
    writeDeliveryWorkflowCheckpoint(path, invalid);
    assert.throws(() => lock(), /recovery/);
    writeDeliveryWorkflowCheckpoint(path, sealed);
    for (const edit of [{ title: "bad" }, { body: "bad" }, { repo: "other/widgets" }, { draft: false },
      { head: "wrong" }, { base: "other" }, { idempotencyKey: create.idempotencyKey }]) {
      const altered = structuredClone(next);
      Object.assign(altered.requests[1], edit);
      assert.throws(() => lock(altered));
    }
    lock();
    assert.throws(() => lock());
    const start = () => startSuccessor(nextPath, next.requests);
    const bound = readDeliveryWorkflowCheckpoint(nextPath);
    const stale = structuredClone(bound);
    stale.preOpenGate.diffIdentity = "sha256:" + "f".repeat(64);
    writeDeliveryWorkflowCheckpoint(nextPath, stale);
    assert.throws(start, /recovery/);
    writeDeliveryWorkflowCheckpoint(nextPath, bound);
    assert.throws(() => startSuccessor(nextPath, plan.requests));
    const guard = start();
    assert.throws(start, /recovery/);
    function check({ pages = [[]], actor = "agent", tip = HEAD, base = BASE, ff = true, after = false } = {}) {
      guard(after ? "create_pr" : "push_code", (cmd, args) => {
        if (args[1] === "user") return { status: 0, stdout: actor };
        if (args[1]?.includes("/pulls?")) {
          assert.ok(args.includes("--paginate") && args.includes("--slurp") && args[1].includes("state=all"));
          return { status: 0, stdout: JSON.stringify(pages) };
        }
        if (args[0] === "merge-base") return { status: ff ? 0 : 1 };
        if (args[0] === "rev-parse") return { status: 0, stdout: MOVED };
        return runner({ branchSha: tip, baseSha: base })(cmd, args);
      });
    }
    for (const bad of [{ actor: "other" }, { tip: MOVED }, { base: HEAD }, { ff: false },
      { pages: [] }, { pages: [[], [{ state: "closed" }]] }, { pages: [[{}]] }, { pages: [null] }]) {
      assert.throws(() => check(bad));
    }
    check();
    assert.throws(() => check({ after: true }));
    assert.throws(() => check({ after: true, tip: MOVED, pages: [[{}]] }));
    check({ after: true, tip: MOVED });
    assert.equal(readDeliveryWorkflowCheckpoint(path).publicationReceipts.push_code.status, "succeeded");
  });
});

for (const outcome of ["success", "interrupted-push", "interrupted-post", "closed-pr", "moved-base"]) {
  test(`publication CLI restricts the successor to one attempt (${outcome})`, { skip: process.platform === "win32" }, () => {
    exerciseSuccessor(outcome);
  });
}

function exerciseSuccessor(outcome) {
  withTemp(directory => {
    const path = writeCheckpoint(directory, checkpointSnapshot());
    const plan = pushPlan(path, { expectedRemoteTip: "absent" }, true);
    lockCreatePrPublicationPlanCheckpoint({ path, plan });
    const nextPath = join(directory, "next.json");
    writeDeliveryWorkflowCheckpoint(nextPath, successorSnapshot());
    const env = { ...process.env, PATH: directory + ":" + process.env.PATH,
      HOME: directory, GITHUB_DELIVERY_AUTHORITY_MODE: "off" };
    const cli = (script, args) => spawnSync(process.execPath, [join(PLANNER, "..", script), ...args],
      { cwd: directory, env, encoding: "utf8" });
    const execute = (file, checkpoint) => cli("github-mutate.mjs",
      ["--request", file, "--execute", "--checkpoint", checkpoint, "--audit", "audit"]);
    writeFileSync(join(directory, "prior"), JSON.stringify(plan));
    writeFileSync(join(directory, "git"), `#!/bin/sh
case "$1" in
  check-ref-format|merge-base) exit 0 ;;
  rev-parse) echo ${MOVED} ;;
  remote) echo https://github.com/acme/widgets.git ;;
  ls-remote)
    if [ "$OUTCOME" = moved-base ] && [ "$4" = refs/heads/main ]; then echo "${HEAD} $4"
    elif [ "$4" = refs/heads/main ]; then echo "${BASE} $4"
    elif [ -f tip ]; then echo "$(cat tip) $4"; fi ;;
  push)
    echo "$*" >>writes
    if [ "$OUTCOME" = interrupted-push ]; then kill -TERM $$; fi
    echo "${'$'}{4%%:*}" >tip ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
    writeFileSync(join(directory, "gh"), `#!/bin/sh
case "$2" in
  user) echo agent ;;
  repos/acme/widgets) echo '{"full_name":"acme/widgets","html_url":"https://github.com/acme/widgets"}' ;;
  */compare/*) if [ "$(cat tip)" = "${HEAD}" ]; then echo diverged; else echo ahead; fi ;;
  */pulls)
    echo POST >>writes
    cat >post
    if [ "$OUTCOME" = interrupted-post ]; then kill -TERM $$; fi
    echo https://github.com/acme/widgets/pull/42 ;;
  */pulls*)
    if [ "$OUTCOME" = closed-pr ]; then echo '[[],[{"state":"closed"}]]'
    elif [ -f post ]; then
      node -e 'const {body,title}=JSON.parse(require("fs").readFileSync("post"));const repo={full_name:"acme/widgets"}; console.log(JSON.stringify([[{body,title,id:42,number:42,html_url:"https://github.com/acme/widgets/pull/42",state:"open",draft:true,user:{login:"agent"},head:{repo,ref:"${BRANCH}",sha:"${MOVED}"},base:{repo,ref:"main",sha:"${BASE}"}}]]))'
    else echo '[[]]'; fi ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
    const first = execute("prior", path);
    assert.equal(first.status, 2);
    const failure = JSON.parse(first.stdout || first.stderr).results[1];
    assert.equal(failure.preWrite?.phase, "pre_write_diverged", first.stdout);
    assert.equal(execute("prior", path).status, 2);
    writeFileSync(join(directory, "input"), JSON.stringify({ checkpoint: nextPath, repo: REPO,
      remote: "origin", branch: BRANCH, base: BASE_REF, expectedRemoteTip: HEAD,
      newTip: MOVED, originalLocalTip: MOVED, title: "Fix widgets", body: "Body", idempotencyKey: "new" }));
    const locked = cli("create-pr-publication-plan.mjs", ["--input", "input", "--recover-from", "prior", "--output", "next"]);
    assert.equal(locked.status, 0, locked.stderr);
    env.OUTCOME = outcome;
    const result = execute("next", nextPath);
    assert.equal(result.status, outcome === "success" ? 0 : 2, result.stdout + result.stderr);
    assert.equal(execute("next", nextPath).status, 2);
    const writes = readFileSync(join(directory, "writes"), "utf8").trim().split("\n");
    const expectedCount = { "closed-pr": 1, "moved-base": 1, "interrupted-push": 2, "interrupted-post": 3, success: 3 };
    assert.equal(writes.length, expectedCount[outcome]);
    if (outcome !== "success") {
      assert.throws(() => assertCreatePrPublicationComplete(readDeliveryWorkflowCheckpoint(nextPath)));
      return;
    }
    assert.equal(writes[1], `push --force-with-lease=refs/heads/${BRANCH}:${HEAD} origin ${MOVED}:refs/heads/${BRANCH}`);
    assert.equal(writes[2], "POST");
    assertCreatePrPublicationComplete(readDeliveryWorkflowCheckpoint(nextPath));
  });
}
