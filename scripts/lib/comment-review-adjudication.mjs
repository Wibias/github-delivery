import { createHash } from "node:crypto";

import { validateCommentReviewResult } from "../comment-review-result.mjs";
import { commentReviewScopeDigest } from "../comment-review-scope.mjs";

const exactSha = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const digestPattern = /^sha256:[0-9a-f]{64}$/;
const repoPattern = /^[a-z0-9_.-]+\/[a-z0-9_.-]+$/;
const runPattern = /^[a-z0-9_-]{1,128}$/i;
const statement = (value) => typeof value === "string" && value.trim().length > 0;
const context = (value) => statement(value) && value === value.trim() && value.length <= 256;

export function commentReviewDigest(bytes) {
  return "sha256:" + createHash("sha256").update(bytes).digest("hex");
}

export function validateBoundCommentReviewScope(scope, { repo, baseSha, headSha, expectedScope } = {}) {
  if (
    scope?.schemaVersion !== 1 || scope.kind !== "github-delivery/comment-review-scope" ||
    typeof scope.repo !== "string" || !repoPattern.test(scope.repo) || !exactSha.test(scope.baseRef ?? "") ||
    !exactSha.test(scope.headRef ?? "") || typeof scope.runId !== "string" || !runPattern.test(scope.runId) ||
    !Array.isArray(scope.files)
  ) throw new Error("comment_review_bound_scope_invalid");
  if (
    (repo && scope.repo !== repo.toLowerCase()) ||
    (baseSha && scope.baseRef !== baseSha) ||
    (headSha && scope.headRef !== headSha) ||
    scope.scopeDigest !== commentReviewScopeDigest(scope) ||
    (expectedScope && scope.scopeDigest !== expectedScope.scopeDigest)
  ) throw new Error("comment_review_bound_scope_mismatch");

  const paths = new Set();
  for (const { path, addedRanges } of scope.files) {
    if (!statement(path) || paths.has(path) || !Array.isArray(addedRanges) || !addedRanges.length) {
      throw new Error("comment_review_bound_scope_invalid");
    }
    paths.add(path);
    let previousEnd = 0;
    for (const { start, end } of addedRanges) {
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start <= previousEnd || end < start) {
        throw new Error("comment_review_bound_scope_invalid");
      }
      previousEnd = end;
    }
  }
  return scope;
}

function findingKey(kind, { path, line, symbol }) {
  return JSON.stringify([kind, path, line, kind === "root-cause" ? symbol : null]);
}

export function validateCommentReviewProof(proof, options = {}) {
  const scope = validateBoundCommentReviewScope(proof?.scope, options);
  const { authorContext, inspectorContext, original, originalDigest, resolution, adjudicatorContext } = proof;
  if (!context(authorContext) || !context(inspectorContext) ||
      authorContext.toLowerCase() === inspectorContext.toLowerCase()) {
    throw new Error("comment_review_independent_inspector_required");
  }
  if (typeof original !== "string" || !digestPattern.test(originalDigest ?? "") ||
      commentReviewDigest(original) !== originalDigest) {
    throw new Error("comment_review_original_digest_mismatch");
  }
  const result = validateCommentReviewResult(scope, JSON.parse(original));
  const pending = new Set([
    ...result.classifications.filter(({ disposition }) => disposition === "DELETE").map((row) => findingKey("delete", row)),
    ...result.rootCauseFlags.map((row) => findingKey("root-cause", row)),
  ]);
  if (pending.size === 0) {
    if (resolution != null || adjudicatorContext != null) throw new Error("comment_review_unexpected_adjudication");
    return "comment-inspector";
  }
  if (resolution == null) throw new Error("pre_open_hygiene_no_comments_changes_pending");
  if (!context(adjudicatorContext) || [authorContext, inspectorContext].some(
    (identity) => adjudicatorContext.toLowerCase() === identity.toLowerCase(),
  )) throw new Error("comment_review_independent_adjudicator_required");

  if (resolution.schemaVersion !== 1 || resolution.kind !== "github-delivery/comment-review-adjudication" ||
      resolution.repo !== scope.repo || resolution.baseSha !== scope.baseRef || resolution.headSha !== scope.headRef ||
      resolution.runId !== scope.runId || resolution.scopeDigest !== scope.scopeDigest ||
      resolution.originalDigest !== originalDigest ||
      !Array.isArray(resolution.decisions)) throw new Error("comment_review_adjudication_scope_mismatch");

  for (const row of resolution.decisions) {
    if (!row || !["delete", "root-cause"].includes(row.kind) ||
        !pending.delete(findingKey(row.kind, row))) throw new Error("comment_review_adjudication_unmatched_finding");
    if (row.verdict !== "reject" || !statement(row.reason) ||
        !Array.isArray(row.evidence) || !row.evidence.length ||
        !row.evidence.some((item) => item?.path === row.path)) {
      throw new Error("pre_open_hygiene_no_comments_changes_pending");
    }
    for (const item of row.evidence) {
      if (!scope.files.some(({ path }) => path === item?.path) ||
          !Number.isSafeInteger(item.line) || item.line < 1 || !statement(item.quote) ||
          item.quote.includes("\n") || item.quote.includes("\r") ||
          (options.sourceLine && options.sourceLine(item.path, item.line) !== item.quote)) {
        throw new Error("comment_review_adjudication_source_mismatch");
      }
    }
  }
  if (pending.size !== 0) throw new Error("comment_review_adjudication_incomplete");
  return "comment-inspector-adjudicated";
}
