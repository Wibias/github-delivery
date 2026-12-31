import { createHash } from "node:crypto";

import {
  assertCreatePrPublicationRequest,
  createPrPublicationPlanLock,
  normalizeCreatePrPublicationPlanLock,
  normalizeCreatePrPublicationReceipts,
  reconcileCreatePrPublicationReceipts,
} from "./create-pr-publication-state.mjs";
import { resolveDeliveryWorkflowProfile } from "./delivery-workflow-profiles.mjs";
import {
  assertPreOpenHygieneEvidence,
  assertPreOpenPublicationEvidence,
  createDeliveryWorkflowController,
  readDeliveryWorkflowCheckpoint,
  writeDeliveryWorkflowCheckpoint,
} from "./delivery-workflow-controller.mjs";
import { mutationOperationKey } from "./mutation-document-execution.mjs";

const EMPTY_EXECUTION_CONTEXT = Object.freeze({
  trustedWorkflowIntent: false,
  trustedExactTextConfirmation: false,
});

const ROUTED_WORKFLOW_INTENT = Object.freeze({
  "supersede-pr": Object.freeze({
    PUBLISH_CHANGE: Object.freeze(new Set(["close_pr"])),
  }),
  "create-pr-for-issue": Object.freeze({
    OPEN_PR: Object.freeze(new Set(["create_pr"])),
    FINAL_GATE: Object.freeze(new Set(["update_pr_body"])),
  }),
  "create-pr-from-local-work": Object.freeze({
    OPEN_PR: Object.freeze(new Set(["create_pr"])),
    REVIEW_FEEDBACK: Object.freeze(new Set(["change_draft_state"])),
    CI: Object.freeze(new Set(["change_draft_state"])),
    FINAL_GATE: Object.freeze(new Set(["change_draft_state"])),
  }),
});
const PRE_OPEN_WORKFLOWS = new Set([
  "create-pr-for-issue",
  "create-pr-from-local-work",
]);
const CREATE_PR_PUBLICATION_PLAN_WORKFLOWS = new Set([
  "create-pr-for-issue",
  "create-pr-from-local-work",
]);
const PRE_OPEN_PUBLICATION_ACTIONS = new Set(["push_code", "create_pr"]);

function routedWorkflowIntentSlot(snapshot, request) {
  const workflow = String(snapshot?.workflow || "");
  const phase = String(snapshot?.phase || "");
  const action = String(request?.action || "");
  if (ROUTED_WORKFLOW_INTENT[workflow]?.[phase]?.has(action) !== true) {
    return null;
  }
  const slot = `${workflow}:${phase}:${action}`;
  // A fork draft is a distinct source intent. Bind it only after the locked
  // operation, reviewed base and draft scope have been verified.
  if (slot === "create-pr-from-local-work:OPEN_PR:create_pr" && request.forkRepo) {
    if (request.forkRepo !== request.headRepo || !request.publishedHead ||
        snapshot.publicationPlan?.operationKeys?.create_pr !== mutationOperationKey(request)) {
      throw new Error("fork_intent_scope_mismatch");
    }
    return slot + ":fork:" + request.forkRepo.toLowerCase();
  }
  return slot;
}

function assertRoutedWorkflowIntentBinding(snapshot, request) {
  const slot = routedWorkflowIntentSlot(snapshot, request);
  const supersedeClose = slot === "supersede-pr:PUBLISH_CHANGE:close_pr";
  if (!supersedeClose && slot !== "create-pr-for-issue:FINAL_GATE:update_pr_body") return;
  if (supersedeClose && request?.mutationMode !== "maintainer") {
    throw new Error("mutation_workflow_intent_mode_mismatch");
  }

  const checkpointPr = Number(snapshot?.pr);
  const requestPr = Number(request?.pr);
  if (!Number.isInteger(checkpointPr) || checkpointPr <= 0 || requestPr !== checkpointPr) {
    throw new Error("mutation_workflow_intent_pr_mismatch");
  }

  const checkpointHead = String(snapshot?.headSha || "").trim().toLowerCase();
  const requestHead = String(request?.expectedHead || "").trim().toLowerCase();
  if (!checkpointHead || requestHead !== checkpointHead
    || (supersedeClose && !/^[0-9a-f]{40}$/.test(checkpointHead))) {
    throw new Error("mutation_workflow_intent_head_mismatch");
  }
}

function routedWorkflowIntentMarkerKey(slot) {
  const digest = createHash("sha256")
    .update(`github-delivery:routed-workflow-intent:${slot}`, "utf8")
    .digest("hex");
  return `payload:${digest}`;
}

function sameIdentity(left, right) {
  return String(left || "").toLowerCase() === String(right || "").toLowerCase();
}

function mutationAuthorization(snapshot, operationKey) {
  return Array.isArray(snapshot?.mutationAuthorizations)
    ? snapshot.mutationAuthorizations.find(
        (entry) => String(entry?.operationKey || "") === operationKey,
      )
    : null;
}

function ensureRoutedWorkflowIntent({ path, snapshot, request, operationKey }) {
  const slot = routedWorkflowIntentSlot(snapshot, request);
  if (!slot) return false;

  const markerKey = routedWorkflowIntentMarkerKey(slot);
  const marker = mutationAuthorization(snapshot, markerKey);
  const authorization = mutationAuthorization(snapshot, operationKey);

  if (marker?.trustedWorkflowIntent === true) {
    if (authorization?.trustedWorkflowIntent === true) return true;
    throw new Error("mutation_workflow_intent_operation_mismatch");
  }

  const profile = resolveDeliveryWorkflowProfile(snapshot.workflow);
  const controller = createDeliveryWorkflowController({
    snapshot,
    graph: profile.graph,
  });
  controller.authorizeMutation({
    operationKey: markerKey,
    trustedWorkflowIntent: true,
  });
  controller.authorizeMutation({
    operationKey,
    trustedWorkflowIntent: true,
  });
  writeDeliveryWorkflowCheckpoint(path, controller.snapshot());
  return true;
}

function assertPublicationCheckpoint(snapshot, request) {
  if (!PRE_OPEN_WORKFLOWS.has(String(snapshot?.workflow || ""))) return;
  if (!PRE_OPEN_PUBLICATION_ACTIONS.has(String(request?.action || ""))) return;
  if (String(snapshot?.phase || "") !== "OPEN_PR") {
    throw new Error("pre_open_publication_phase_invalid");
  }
  assertPreOpenHygieneEvidence(snapshot, request);
  assertPreOpenPublicationEvidence(snapshot, request);
  if (request?.action === "create_pr" && request?.draft !== true) {
    throw new Error("routed_create_pr_requires_draft");
  }
  assertCreatePrPublicationRequest(snapshot, request);
}

function samePublicationLock(left, right) {
  const current = normalizeCreatePrPublicationPlanLock(left);
  const next = normalizeCreatePrPublicationPlanLock(right);
  if (!current || !next || current.mode !== next.mode) return false;
  if (!sameIdentity(current.headSha, next.headSha)) return false;
  if (current.operationKeys.create_pr !== next.operationKeys.create_pr) return false;
  if (current.mode === "already-published") {
    return Boolean(
      current.publishedHead &&
      next.publishedHead &&
      sameIdentity(current.publishedHead.repo, next.publishedHead.repo) &&
      current.publishedHead.remote === next.publishedHead.remote &&
      current.publishedHead.branch === next.publishedHead.branch &&
      current.publishedHead.base === next.publishedHead.base &&
      sameIdentity(current.publishedHead.sha, next.publishedHead.sha)
    );
  }
  return current.operationKeys.push_code === next.operationKeys.push_code;
}

export function lockCreatePrPublicationPlanCheckpoint({ path, plan } = {}) {
  if (!path) throw new Error("checkpoint path is required");
  const snapshot = readDeliveryWorkflowCheckpoint(path);
  if (!CREATE_PR_PUBLICATION_PLAN_WORKFLOWS.has(String(snapshot.workflow || ""))) {
    throw new Error("create_pr_publication_plan_not_required");
  }
  if (!["PREOPEN_GATE", "OPEN_PR"].includes(String(snapshot.phase || ""))) {
    throw new Error("create_pr_publication_plan_phase_invalid");
  }
  const lock = createPrPublicationPlanLock(plan, { headSha: snapshot.headSha });
  if (snapshot.publicationPlan) {
    if (!samePublicationLock(snapshot.publicationPlan, lock)) {
      throw new Error("create_pr_publication_plan_already_locked");
    }
    return normalizeCreatePrPublicationPlanLock(snapshot.publicationPlan);
  }
  snapshot.publicationPlan = lock;
  snapshot.publicationReceipts = {};
  writeDeliveryWorkflowCheckpoint(path, snapshot);
  return structuredClone(lock);
}

export function replanCreatePrPublicationPlanCheckpoint({
  path,
  plan,
  reason,
  now = Date.now,
} = {}) {
  if (!path) throw new Error("checkpoint path is required");
  const snapshot = readDeliveryWorkflowCheckpoint(path);
  if (!CREATE_PR_PUBLICATION_PLAN_WORKFLOWS.has(String(snapshot.workflow || ""))) {
    throw new Error("create_pr_publication_plan_not_required");
  }
  if (!["PREOPEN_GATE", "OPEN_PR"].includes(String(snapshot.phase || ""))) {
    throw new Error("create_pr_publication_plan_phase_invalid");
  }
  if (snapshot.publicationRecovery) throw new Error("publication_recovery_hold");
  const existing = normalizeCreatePrPublicationPlanLock(snapshot.publicationPlan);
  if (!existing) throw new Error("create_pr_publication_plan_missing");
  const next = createPrPublicationPlanLock(plan, { headSha: snapshot.headSha, now });
  if (existing.mode === "already-published") {
    if (!samePublicationLock(existing, next)) {
      throw new Error("create_pr_publication_plan_already_locked");
    }
    return structuredClone(existing);
  }
  const forkPush = next.mode === "push" && plan.requests[0]?.forkRepo;
  if (next.mode !== "already-published" && !forkPush) {
    throw new Error("create_pr_publication_replan_mode_invalid");
  }
  const text = String(reason || "").trim();
  if (!text || text.length > 240) {
    throw new Error("create_pr_publication_replan_reason_required");
  }
  const gate = snapshot.preOpenGate;
  if (!gate || gate.decision !== "ready") {
    throw new Error("create_pr_publication_replan_evidence_missing");
  }
  if (
    !snapshot.repo ||
    !snapshot.baseSha ||
    !snapshot.headSha ||
    !sameIdentity(gate.repo, snapshot.repo) ||
    !sameIdentity(gate.baseSha, snapshot.baseSha) ||
    !sameIdentity(gate.headSha, snapshot.headSha)
  ) {
    throw new Error("create_pr_publication_replan_evidence_mismatch");
  }
  if (!sameIdentity(existing.headSha, snapshot.headSha)) {
    throw new Error("create_pr_publication_plan_stale");
  }
  if (forkPush) {
    // A failed same-repo attempt can change only the source, not the reviewed PR or lease.
    const [push, create] = plan.requests;
    const { forkRepo, reviewedBase, base, ...oldPush } = push;
    const { headRepo, forkRepo: source, reviewedBase: reviewed, ...oldCreate } = create;
    oldCreate.head = push.branch;
    if (source !== forkRepo || headRepo !== forkRepo || create.head !== forkRepo.split("/")[0] + ":" + push.branch ||
        reviewed !== reviewedBase || base !== create.base || push.expectedRemoteTip !== "absent" ||
        mutationOperationKey(oldPush) !== existing.operationKeys.push_code ||
        mutationOperationKey(oldCreate) !== existing.operationKeys.create_pr) {
      throw new Error("create_pr_publication_replan_scope_mismatch");
    }
    assertPreOpenPublicationEvidence(snapshot, push);
    assertPreOpenPublicationEvidence(snapshot, create);
  } else {
    if (!sameIdentity(next.publishedHead.repo, snapshot.repo)) {
      throw new Error("create_pr_publication_replan_repo_mismatch");
    }
    if (!sameIdentity(next.publishedHead.sha, snapshot.headSha)) {
      throw new Error("create_pr_publication_replan_head_mismatch");
    }
    const [create] = plan.requests;
    const { publishedHead, ...withoutHead } = create;
    const matchesOriginal = next.operationKeys.create_pr === existing.operationKeys.create_pr ||
      (existing.pushRemote === publishedHead.remote &&
        mutationOperationKey(withoutHead) === existing.operationKeys.create_pr);
    if (!gate.headRef || !gate.baseRef || !matchesOriginal) {
      throw new Error("create_pr_publication_replan_scope_mismatch");
    }
    assertPreOpenPublicationEvidence(snapshot, create);
  }
  const receipts = normalizeCreatePrPublicationReceipts(snapshot.publicationReceipts);
  if (Object.keys(receipts).length > 0) {
    throw new Error("create_pr_publication_replan_receipts_present");
  }
  const replanned = normalizeCreatePrPublicationPlanLock({
    ...next,
    replannedFrom: {
      mode: existing.mode,
      headSha: existing.headSha,
      pushOperationKey: existing.operationKeys.push_code,
      createPrOperationKey: existing.operationKeys.create_pr,
      reason: text,
      replannedAt: now(),
    },
  });
  if (!replanned) throw new Error("create_pr_publication_plan_invalid");
  snapshot.publicationPlan = replanned;
  snapshot.publicationReceipts = {};
  writeDeliveryWorkflowCheckpoint(path, snapshot);
  return structuredClone(replanned);
}

export function prepareLockedPublication({ path, requests } = {}) {
  if (!path) return null;
  return validatePublicationSnapshot(readDeliveryWorkflowCheckpoint(path), requests);
}

export function validatePublicationSnapshot(snapshot, requests) {
  const lock = normalizeCreatePrPublicationPlanLock(snapshot.publicationPlan);
  if (snapshot.workflow !== "create-pr-from-local-work" ||
      !requests.some((request) => PRE_OPEN_PUBLICATION_ACTIONS.has(request.action))) return null;
  if (snapshot.publicationRecovery && snapshot.publicationRecovery.phase !== "successor") {
    throw new Error("publication_recovery_hold");
  }
  const actions = requests.map((request) => request.action).join(",");
  const expected = lock?.mode === "push" ? "push_code,create_pr" : "create_pr";
  const create = requests.at(-1);
  const push = lock?.mode === "push" ? requests[0] : null;
  if (!lock || actions !== expected) {
    throw new Error("create_pr_publication_use_locked_plan");
  }
  for (const request of requests) assertPublicationCheckpoint(snapshot, request);
  const scope = create.publishedHead;
  if (!scope || !sameIdentity(scope.sha, snapshot.headSha) ||
      (push && (scope.remote !== push.remote || scope.branch !== push.branch))) {
    throw new Error("create_pr_publication_exact_head_plan_required");
  }
  const receipts = normalizeCreatePrPublicationReceipts(snapshot.publicationReceipts);
  return {
    lockedCreatePrKey: lock.operationKeys.create_pr,
    completedOperationKeys: ["push_code", "create_pr"].flatMap((action) =>
      receipts[action]?.operationKey && receipts[action].operationKey === lock.operationKeys[action]
        ? [lock.operationKeys[action]]
        : []),
    remote: scope.remote,
    base: create.base,
    baseSha: snapshot.baseSha,
  };
}

export function mutationExecutionContextFromCheckpoint({ path, request } = {}) {
  if (!path) return { ...EMPTY_EXECUTION_CONTEXT };
  const snapshot = readDeliveryWorkflowCheckpoint(path);
  const requestRepo = String(request?.repo || "").trim();
  if (
    requestRepo &&
    String(snapshot.repo || "").toLowerCase() !== requestRepo.toLowerCase()
  ) {
    throw new Error("mutation_checkpoint_repo_mismatch");
  }
  if (snapshot.workflow === "supersede-pr" && request?.action === "close_pr"
    && snapshot.phase !== "PUBLISH_CHANGE") {
    return { ...EMPTY_EXECUTION_CONTEXT };
  }
  assertPublicationCheckpoint(snapshot, request);
  assertRoutedWorkflowIntentBinding(snapshot, request);
  const operationKey = mutationOperationKey(request);
  const routedWorkflowIntent = ensureRoutedWorkflowIntent({
    path,
    snapshot,
    request,
    operationKey,
  });
  const authorization = mutationAuthorization(snapshot, operationKey);
  return {
    trustedWorkflowIntent:
      routedWorkflowIntent || authorization?.trustedWorkflowIntent === true,
    trustedExactTextConfirmation:
      authorization?.trustedExactTextConfirmation === true,
  };
}

export function reconcileMutationCheckpoint({ path, output } = {}) {
  if (!path) return { changed: false, checkpoint: null };
  const snapshot = readDeliveryWorkflowCheckpoint(path);
  const publication = reconcileCreatePrPublicationReceipts(snapshot, output);
  if (publication.changed) snapshot.publicationReceipts = publication.receipts;

  const profile = resolveDeliveryWorkflowProfile(snapshot.workflow);
  const controller = createDeliveryWorkflowController({
    snapshot,
    graph: profile.graph,
  });
  const result = controller.reconcileMutationResult(output);
  const changed = result.changed || publication.changed;
  if (changed) {
    writeDeliveryWorkflowCheckpoint(path, controller.snapshot());
  }
  return {
    ...result,
    changed,
    checkpoint: path,
  };
}
