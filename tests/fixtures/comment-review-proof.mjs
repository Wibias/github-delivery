import { parseCommentReviewScopePatch } from "../../scripts/comment-review-scope.mjs";
import { commentReviewDigest } from "../../scripts/lib/comment-review-adjudication.mjs";

export function commentProof({
  repo = "acme/widgets", baseSha = "a".repeat(40), headSha = "b".repeat(40),
  patch = "+++ b/src/fixture.mjs\n@@ -0,0 +1 @@\n+export const n = 1;",
  runId = "review-1",
} = {}) {
  const scope = parseCommentReviewScopePatch(patch, { repo, baseRef: baseSha, headRef: headSha, runId });
  const result = inspectorResult(scope);
  const original = JSON.stringify(result) + "\n";
  return {
    scope, original, originalDigest: commentReviewDigest(original),
    authorContext: "author-session", inspectorContext: "inspector-session",
  };
}

export function inspectorResult(scope) {
  return {
    schemaVersion: 1, kind: "github-delivery/comment-review-result",
    scopeDigest: scope.scopeDigest, runId: scope.runId,
    coverage: scope.files.map(({ path, addedRanges }) => ({ path, nonCommentRanges: addedRanges })),
    classifications: [], rootCauseFlags: [],
  };
}
