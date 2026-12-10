import assert from "node:assert/strict";
import test from "node:test";

import {
  lineInCommentReviewScope,
  parseCommentReviewScopePatch,
} from "../../scripts/comment-review-scope.mjs";
import { validateCommentReviewResult } from "../../scripts/comment-review-result.mjs";

const PATCH = `diff --git a/src/a.ts b/src/a.ts
index 1111111..2222222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -2,0 +3,2 @@
+// new comment
+const value = 1;
@@ -8,2 +10 @@
-old
-old2
+// replacement comment
`;

test("comment review scope contains only new-side added lines", () => {
  const scope = parseCommentReviewScopePatch(PATCH, { baseRef: "base", headRef: "head" });
  assert.deepEqual(scope.files, [
    {
      path: "src/a.ts",
      addedRanges: [
        { start: 3, end: 4 },
        { start: 10, end: 10 },
      ],
    },
  ]);
  assert.equal(lineInCommentReviewScope(scope, "src/a.ts", 3), true);
  assert.equal(lineInCommentReviewScope(scope, "src/a.ts", 8), false);
});

test("final comment result accepts unique classifications inside added-line scope", () => {
  const scope = parseCommentReviewScopePatch(PATCH);
  const result = validateCommentReviewResult(scope, {
    schemaVersion: 1,
    kind: "github-delivery/comment-review-result",
    scopeDigest: scope.scopeDigest,
    classifications: [
      { path: "src/a.ts", line: 3, disposition: "DELETE", reason: "narration" },
      { path: "src/a.ts", line: 10, disposition: "KEEP", reason: "public API contract" },
    ],
    rootCauseFlags: [
      { path: "src/a.ts", line: 3, symbol: "value", reason: "encode the invariant" },
    ],
  });
  assert.equal(result.deletionCount, 1);
});

test("run-bound scope rejects a result from another inspector invocation even on the same head", () => {
  const scope = parseCommentReviewScopePatch(PATCH, {
    baseRef: "base",
    headRef: "head",
    runId: "rr-191-current",
  });
  const previousRun = {
    schemaVersion: 1,
    kind: "github-delivery/comment-review-result",
    scopeDigest: scope.scopeDigest,
    runId: "rr-191-previous",
    classifications: [],
    rootCauseFlags: [],
  };

  assert.throws(
    () => validateCommentReviewResult(scope, previousRun),
    /comment_review_result_run_mismatch/,
  );

  const current = validateCommentReviewResult(scope, {
    ...previousRun,
    runId: "rr-191-current",
  });
  assert.equal(current.runId, "rr-191-current");
});

test("final comment result rejects pre-existing lines, duplicate classifications, and detached flags", () => {
  const scope = parseCommentReviewScopePatch(PATCH);
  const base = {
    schemaVersion: 1,
    kind: "github-delivery/comment-review-result",
    scopeDigest: scope.scopeDigest,
    rootCauseFlags: [],
  };
  assert.throws(
    () => validateCommentReviewResult(scope, {
      ...base,
      classifications: [{ path: "src/a.ts", line: 2, disposition: "DELETE", reason: "old" }],
    }),
    /comment_review_result_scope_escape/,
  );
  assert.throws(
    () => validateCommentReviewResult(scope, {
      ...base,
      classifications: [
        { path: "src/a.ts", line: 3, disposition: "DELETE", reason: "one" },
        { path: "src/a.ts", line: 3, disposition: "KEEP", reason: "two" },
      ],
    }),
    /comment_review_result_duplicate_classification/,
  );
  assert.throws(
    () => validateCommentReviewResult(scope, {
      ...base,
      classifications: [{ path: "src/a.ts", line: 3, disposition: "KEEP", reason: "keep" }],
      rootCauseFlags: [{ path: "src/a.ts", line: 3, symbol: "value", reason: "flag" }],
    }),
    /comment_review_result_flag_without_delete/,
  );
});

test("added text resembling a patch header stays in the scope of its own file", () => {
  const scope = parseCommentReviewScopePatch([
    "+++ b/space name.txt\t", "@@ -1 +1,2 @@",
    "--- text", "+++ not-a-header", "+// another added line", "",
    "+++ b/next.txt", "@@ -0,0 +1 @@", "+next", "",
  ].join("\n"));
  assert.deepEqual(scope.files, [
    { path: "space name.txt", addedRanges: [{ start: 1, end: 2 }] },
    { path: "next.txt", addedRanges: [{ start: 1, end: 1 }] },
  ]);
});
