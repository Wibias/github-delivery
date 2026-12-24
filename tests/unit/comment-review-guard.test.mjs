import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

import {
  captureCommentReviewSnapshot,
  discardCommentReviewSnapshot,
  restoreCommentReviewSnapshot,
  verifyCommentReviewSnapshot,
} from "../../scripts/comment-review-guard.mjs";

const GUARD_SCRIPT = resolve(import.meta.dirname, "../../scripts/comment-review-guard.mjs");

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "gd-comment-review-"));
  writeFileSync(join(root, "a.ts"), Buffer.from("// keep\nconst a = 1;\n", "utf8"));
  writeFileSync(join(root, "b.ts"), Buffer.from("const b = 2;\n", "utf8"));
  return root;
}

function snapshotFor(root) {
  return `${root}.snapshot.json`;
}

test("captures scoped bytes outside the repo, detects reviewer mutation, and restores exact bytes", () => {
  const root = fixture();
  const snapshot = snapshotFor(root);
  try {
    const before = readFileSync(join(root, "a.ts"));
    const captured = captureCommentReviewSnapshot({
      root,
      files: ["a.ts", "b.ts"],
      snapshotPath: snapshot,
    });
    assert.equal(captured.fileCount, 2);
    assert.equal(verifyCommentReviewSnapshot({ root, snapshotPath: snapshot }).unchanged, true);

    writeFileSync(join(root, "a.ts"), "const a = 1;\n", "utf8");
    const changed = verifyCommentReviewSnapshot({ root, snapshotPath: snapshot });
    assert.equal(changed.unchanged, false);
    assert.deepEqual(changed.changedFiles, ["a.ts"]);

    const restored = restoreCommentReviewSnapshot({ root, snapshotPath: snapshot });
    assert.deepEqual(restored.restoredFiles, ["a.ts"]);
    assert.deepEqual(readFileSync(join(root, "a.ts")), before);
    assert.equal(verifyCommentReviewSnapshot({ root, snapshotPath: snapshot }).unchanged, true);
  } finally {
    rmSync(snapshot, { force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

test("capture rejects paths outside the repository root", () => {
  const root = fixture();
  const snapshot = snapshotFor(root);
  try {
    assert.throws(
      () => captureCommentReviewSnapshot({ root, files: ["../outside.ts"], snapshotPath: snapshot }),
      /comment_review_scope_path_invalid/,
    );
  } finally {
    rmSync(snapshot, { force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

test("capture rejects a backup path inside the repository", () => {
  const root = fixture();
  const snapshot = join(root, ".review-snapshot.json");
  try {
    assert.throws(
      () => captureCommentReviewSnapshot({ root, files: ["a.ts"], snapshotPath: snapshot }),
      /comment_review_snapshot_must_be_outside_root/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("discard removes the private snapshot after the reviewer window", () => {
  const root = fixture();
  const snapshot = snapshotFor(root);
  try {
    captureCommentReviewSnapshot({ root, files: ["a.ts"], snapshotPath: snapshot });
    const result = discardCommentReviewSnapshot({ snapshotPath: snapshot });
    assert.equal(result.discarded, true);
    assert.throws(() => readFileSync(snapshot), /ENOENT/);
  } finally {
    rmSync(snapshot, { force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI capture accepts a comment-review-scope object with { path, addedRanges } entries", () => {
  const root = fixture();
  const snapshot = snapshotFor(root);
  const scopeFile = `${root}.scope.json`;
  try {
    writeFileSync(
      scopeFile,
      JSON.stringify({
        schemaVersion: 1,
        kind: "github-delivery/comment-review-scope",
        files: [
          { path: "a.ts", addedRanges: [{ start: 1, end: 2 }] },
          { path: "b.ts", addedRanges: [{ start: 1, end: 1 }] },
        ],
      }),
      "utf8",
    );
    const result = spawnSync(
      process.execPath,
      [GUARD_SCRIPT, "capture", "--root", root, "--files", scopeFile, "--snapshot", snapshot],
      { encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    const captured = JSON.parse(result.stdout);
    assert.equal(captured.fileCount, 2);
    assert.deepEqual(captured.files, ["a.ts", "b.ts"]);
    assert.equal(verifyCommentReviewSnapshot({ root, snapshotPath: snapshot }).unchanged, true);
  } finally {
    rmSync(scopeFile, { force: true });
    rmSync(snapshot, { force: true });
    rmSync(root, { recursive: true, force: true });
  }
});
