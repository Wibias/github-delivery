import { resolve } from "node:path";

import { parseCommentReviewScopePatch } from "../comment-review-scope.mjs";
import { boundedSpawnSync } from "./subprocess-policy.mjs";

function git(root, args) {
  const result = boundedSpawnSync("git", args, {
    cwd: resolve(root), encoding: "utf8", maxBuffer: 50 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error(String(result.stderr || "comment_review_git_failed").trim());
  return String(result.stdout || "");
}

export function commentReviewCommit(root, ref) {
  return git(root, ["rev-parse", "--verify", "--end-of-options", ref + "^{commit}"]).trim();
}

export function deriveCommentReviewScope(root, { repo, baseRef, headRef, runId }) {
  const base = commentReviewCommit(root, baseRef);
  const head = commentReviewCommit(root, headRef);
  const patch = git(root, [
    "-c", "core.quotePath=false", "diff", "--no-ext-diff", "--no-textconv", "--no-color",
    "--src-prefix=a/", "--dst-prefix=b/", "--unified=0", base + "..." + head, "--",
  ]);
  return parseCommentReviewScopePatch(patch, { repo, baseRef: base, headRef: head, runId });
}

export function commentReviewSourceLines(root, head) {
  const sources = new Map();
  return (path, line) => {
    if (!sources.has(path)) sources.set(path, git(root, ["show", head + ":" + path]).split(/\r?\n/));
    return sources.get(path)[line - 1];
  };
}

export function assertCommentReviewCheckout(root, { headRef, files }) {
  if (commentReviewCommit(root, "HEAD") !== headRef ||
      (files.length && git(root, ["--literal-pathspecs", "diff", "--name-only", "HEAD", "--",
        ...files.map(({ path }) => path)]).length)) {
    throw new Error("comment_review_checkout_not_at_clean_scoped_head");
  }
}
