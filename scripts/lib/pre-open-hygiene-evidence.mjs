import { validateCommentReviewProof } from "./comment-review-adjudication.mjs";

const PASS_IDS = Object.freeze(["no-comments", "simplify"]);
const OUTCOMES = new Set(["clean", "applied", "skipped"]);

function plainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requiredString(value, code) {
  const text = String(value || "").trim();
  if (!text) throw new Error(code);
  return text;
}

function validateNoComments(entry, proof, options) {
  const outcome = requiredString(entry?.outcome, "pre_open_hygiene_no_comments_outcome_required");
  if (!["clean", "adjudicated", "skipped"].includes(outcome)) throw new Error("pre_open_hygiene_no_comments_outcome_invalid");
  const method = requiredString(entry?.method, "pre_open_hygiene_no_comments_method_required");
  if (outcome === "skipped") {
    if (method !== "opt-out" || !String(entry?.reason || "").trim()) {
      throw new Error("pre_open_hygiene_no_comments_skip_invalid");
    }
    throw new Error("pre_open_hygiene_skip_requires_trusted_user_intent");
  } else {
    if (entry?.scopeKind !== "diff-added-lines") {
      throw new Error("pre_open_hygiene_no_comments_scope_invalid");
    }
    if (entry?.resultValid !== true) {
      throw new Error("pre_open_hygiene_no_comments_result_invalid");
    }
    if (entry?.workspaceVerified !== true) {
      throw new Error("pre_open_hygiene_no_comments_workspace_unverified");
    }
  }
  const expectedMethod = validateCommentReviewProof(proof, options);
  const expectedOutcome = expectedMethod === "comment-inspector" ? "clean" : "adjudicated";
  if (method !== expectedMethod || outcome !== expectedOutcome) {
    throw new Error("pre_open_hygiene_no_comments_method_mismatch");
  }
  return {
    outcome,
    method,
    scopeKind: "diff-added-lines",
    resultValid: true,
    workspaceVerified: true,
  };
}

function validateSimplify(entry) {
  const outcome = requiredString(entry?.outcome, "pre_open_hygiene_simplify_outcome_required");
  if (!OUTCOMES.has(outcome)) throw new Error("pre_open_hygiene_simplify_outcome_invalid");
  const method = requiredString(entry?.method, "pre_open_hygiene_simplify_method_required");
  if (outcome === "skipped") {
    if (method !== "opt-out" || !String(entry?.reason || "").trim()) {
      throw new Error("pre_open_hygiene_simplify_skip_invalid");
    }
    throw new Error("pre_open_hygiene_skip_requires_trusted_user_intent");
  }
  if (entry?.validationPassed !== true) {
    throw new Error("pre_open_hygiene_simplify_validation_required");
  }
  return {
    outcome,
    method,
    validationPassed: true,
  };
}

export function validatePreOpenHygieneEvidence(value, options = {}) {
  const { headSha } = options;
  if (!plainObject(value) || value.kind !== "github-delivery/pre-open-hygiene-evidence") {
    throw new Error("pre_open_hygiene_evidence_invalid");
  }
  if (value.schemaVersion !== 2) throw new Error("pre_open_hygiene_original_receipt_required");
  const evidenceHead = requiredString(value.headSha, "pre_open_hygiene_head_required");
  if (headSha && evidenceHead.toLowerCase() !== String(headSha).toLowerCase()) {
    throw new Error("pre_open_hygiene_head_mismatch");
  }
  if (!plainObject(value.passes)) throw new Error("pre_open_hygiene_passes_required");
  for (const id of PASS_IDS) {
    if (!plainObject(value.passes[id])) throw new Error(`pre_open_hygiene_${id.replaceAll("-", "_")}_missing`);
  }
  return {
    schemaVersion: 2,
    kind: "github-delivery/pre-open-hygiene-evidence",
    headSha: evidenceHead,
    commentReview: value.commentReview,
    passes: {
      "no-comments": validateNoComments(value.passes["no-comments"], value.commentReview, { ...options, headSha: evidenceHead }),
      simplify: validateSimplify(value.passes.simplify),
    },
  };
}

export function buildPreOpenHygieneEvidence({
  commentReview,
  guardVerification,
  simplify,
  headSha,
  ...options
} = {}) {
  const expectedHead = requiredString(headSha, "pre_open_hygiene_head_required");
  const method = validateCommentReviewProof(commentReview, { ...options, headSha: expectedHead });
  if (
    !plainObject(guardVerification) ||
    guardVerification.unchanged !== true ||
    (Array.isArray(guardVerification.changedFiles) && guardVerification.changedFiles.length !== 0)
  ) {
    throw new Error("pre_open_hygiene_comment_workspace_unverified");
  }
  const scopedFileCount = commentReview.scope.files.length;
  if (
    Number.isInteger(guardVerification.fileCount) &&
    guardVerification.fileCount !== scopedFileCount
  ) {
    throw new Error("pre_open_hygiene_comment_guard_scope_mismatch");
  }

  return {
    schemaVersion: 2,
    kind: "github-delivery/pre-open-hygiene-evidence",
    headSha: expectedHead,
    commentReview,
    passes: {
      "no-comments": {
        outcome: method === "comment-inspector" ? "clean" : "adjudicated",
        method,
        scopeKind: "diff-added-lines",
        resultValid: true,
        workspaceVerified: true,
      },
      simplify: validateSimplify(simplify),
    },
  };
}

export function preOpenHygieneReceipts(value, { now = Date.now, ...options } = {}) {
  const evidence = validatePreOpenHygieneEvidence(value, options);
  const recordedAt = now();
  return {
    noComments: {
      status: "done",
      headSha: evidence.headSha,
      source: "pre-open-gate",
      outcome: evidence.passes["no-comments"].outcome,
      method: evidence.passes["no-comments"].method,
      commentReview: evidence.commentReview,
      recordedAt,
    },
    simplify: {
      status: "done",
      headSha: evidence.headSha,
      source: "pre-open-gate",
      outcome: evidence.passes.simplify.outcome,
      method: evidence.passes.simplify.method,
      recordedAt,
    },
  };
}
