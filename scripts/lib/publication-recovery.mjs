import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { createPrPublicationPlanLock } from "./create-pr-publication-state.mjs";
import { buildCreatePrPublicationPlan } from "./create-pr-publication-plan.mjs";
import { readDeliveryWorkflowCheckpoint as read, writeDeliveryWorkflowCheckpoint as write } from "./delivery-workflow-controller.mjs";
import { withExclusiveInstallLock } from "./install-lock.mjs";
import { PublishedHeadDiverged, verifyRecoveryBoundary } from "./lifecycle-mutations.mjs";
import { prepareLockedPublication, validatePublicationSnapshot } from "./mutation-checkpoint.mjs";
import { mutationOperationKey } from "./mutation-document-execution.mjs";

function requireProof(ok) {
  if (!ok) throw new Error("publication_recovery_evidence_invalid");
}

export function recordDivergence({ path, requests, success, failed, error }) {
  if (!(error instanceof PublishedHeadDiverged) || success?.status !== "succeeded" ||
      success.action !== "push_code" || !success.executed || success.skipped || requests.length !== 2) return;
  const [push, create] = requests;
  const state = read(path);
  if (state.publicationRecovery || create.forkRepo || push.forkRepo) return;
  const keys = state.publicationPlan.operationKeys;
  requireProof(success.verification === state.headSha && success.operationKey === keys.push_code &&
    failed.action === "create_pr" && failed.status === "failed" && failed.operationKey === keys.create_pr &&
    error.head === state.headSha && error.base === state.baseSha && error.actor &&
    push.repo === state.repo && create.repo === state.repo && create.head === push.branch &&
    create.base === state.preOpenGate.baseRef && create.draft && create.idempotencyKey);
  state.publicationRecovery = {
    phase: "pre_write_diverged", actor: error.actor, head: error.head, base: error.base,
    keys, ...review(state), push: state.publicationReceipts.push_code, recordedAt: Date.now(),
  };
  write(path, state);
  failed.preWrite = structuredClone(state.publicationRecovery);
}

function checkPrior(state) {
  const proof = state.publicationRecovery;
  const receipt = state.publicationReceipts.push_code;
  requireProof(state.workflow === "create-pr-from-local-work" && state.phase === "OPEN_PR" &&
    proof?.phase === "pre_write_diverged" && proof.digest === review(state).digest && proof.actor && proof.head === state.headSha &&
    proof.base === state.baseSha && isDeepStrictEqual(proof.keys, state.publicationPlan.operationKeys) &&
    receipt?.status === "succeeded" && receipt.action === "push_code" &&
    receipt.operationKey === proof.keys.push_code && isDeepStrictEqual(proof.push, receipt) &&
    !state.publicationReceipts.create_pr && !state.blockers.length);
  return proof;
}

function review(state) {
  const evidence = [state.repo, state.baseSha, state.headSha, state.preOpenGate, state.hygienePasses, state.publicationPlan];
  return { digest: createHash("sha256").update(JSON.stringify(evidence)).digest("hex") };
}

export function lockSuccessor({ previous, plan }) {
  const prior = realpathSync(previous.execute.checkpoint);
  const path = realpathSync(plan.execute.checkpoint);
  requireProof(prior !== path);
  const bind = () => {
    const old = read(prior);
    const proof = checkPrior(old);
    const state = read(path);
    const [push, create] = previous.requests;
    requireProof(!proof.successor && previous.requests.length === 2 && !previous.operations &&
      !push.authorityGrant && !create.authorityGrant &&
      mutationOperationKey(push) === proof.keys.push_code && mutationOperationKey(create) === proof.keys.create_pr &&
      state.workflow === old.workflow && state.repo === old.repo && !state.publicationPlan &&
      !state.publicationRecovery && !Object.keys(state.publicationReceipts).length &&
      !state.mutationAuthorizations.length && !state.blockers.length && state.headSha !== old.headSha &&
      state.preOpenGate?.fileCount > 0 && state.preOpenGate.baseRef === create.base &&
      state.preOpenGate.diffIdentity !== old.preOpenGate.diffIdentity &&
      state.hygienePasses.noComments?.commentReview?.scope.runId !== old.hygienePasses.noComments.commentReview.scope.runId);
    const key = plan.requests[1]?.idempotencyKey;
    requireProof(typeof key === "string" && key.trim() && key !== create.idempotencyKey);
    const expected = buildCreatePrPublicationPlan({
      checkpoint: plan.execute.checkpoint, repo: old.repo, remote: push.remote, branch: push.branch,
      base: create.base, title: create.title, body: create.body, idempotencyKey: key,
      expectedRemoteTip: old.headSha, originalLocalTip: state.headSha, newTip: state.headSha,
    }, { verifyAfterPush: true });
    requireProof(isDeepStrictEqual(plan, expected));
    state.publicationPlan = createPrPublicationPlanLock(plan, { headSha: state.headSha });
    requireProof(validatePublicationSnapshot(state, plan.requests));
    proof.successor = { path, ...review(state), keys: state.publicationPlan.operationKeys };
    state.publicationRecovery = { phase: "successor", prior, keys: proof.keys };
    write(prior, old);
    write(path, state);
  };
  return withExclusiveInstallLock(prior + ".publication.lock", () =>
    withExclusiveInstallLock(path + ".publication.lock", bind));
}

export function startSuccessor(path, requests) {
  const state = read(path);
  const link = state.publicationRecovery;
  if (!link) return null;
  requireProof(link.phase === "successor" && !state.blockers.length && !Object.keys(state.publicationReceipts).length);
  const proof = checkPrior(read(link.prior));
  requireProof(isDeepStrictEqual(proof.keys, link.keys) &&
    isDeepStrictEqual(proof.successor, { path: realpathSync(path), ...review(state), keys: state.publicationPlan.operationKeys }));
  prepareLockedPublication({ path, requests });
  link.phase = "attempted";
  write(path, state);
  return (action, runner) => verifyRecoveryBoundary({
    push: requests[0], create: requests[1], actor: proof.actor, baseSha: state.baseSha, action, runner,
  });
}
