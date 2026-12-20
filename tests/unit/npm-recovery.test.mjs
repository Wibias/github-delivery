import assert from "node:assert/strict";
import test from "node:test";

import { resolveNpmRecovery } from "../../scripts/resolve-npm-recovery.mjs";

const source = "a".repeat(40);
const tag = "v1.12.1";
const params = { helper: tag + "-npm.1", version: "1.12.1", repo: "owner/repo", branch: "main" };

function fixture() {
  const ref = { ref: "refs/tags/" + tag, object: { type: "commit", sha: source } };
  const release = { tag_name: tag, draft: false, prerelease: false, published_at: "2026-01-01" };
  const comparison = { status: "ahead", base_commit: { sha: source }, merge_base_commit: { sha: source } };
  const data = new Map([
    ["repos/owner/repo/git/ref/tags/" + tag, ref],
    ["repos/owner/repo/releases/latest", release],
    ["repos/owner/repo/compare/" + source + "...main", comparison],
  ]);
  const read = path => {
    assert.ok(data.has(path), path);
    return data.get(path);
  };
  return { ref, release, comparison, read };
}

test("recovery uses only the exact stable tag on protected main", () => {
  const { read } = fixture();
  assert.deepEqual(resolveNpmRecovery({ ...params, read }), {
    sourceCommit: source, sourceRef: "refs/tags/" + tag,
  });
});

test("wrong helper, version or release stops recovery", () => {
  const { read, release } = fixture();
  for (const helper of [tag, "v1.12.0-npm.1", tag + "-npm.2", tag + "-npm.1\nfoo=bar"]) {
    assert.throws(() => resolveNpmRecovery({ ...params, helper, read }), /npm_recovery_tag_invalid/);
  }
  for (const change of [{ draft: true }, { prerelease: true }, { published_at: null }, { tag_name: "v1.12.2" }]) {
    const original = { ...release };
    Object.assign(release, change);
    assert.throws(() => resolveNpmRecovery({ ...params, read }), /npm_recovery_release_invalid/);
    Object.assign(release, original);
  }
});

test("recovery rejects indirect tags, invalid object IDs and commits off protected main", () => {
  const { read, ref, comparison } = fixture();
  ref.object.type = "tag";
  assert.throws(() => resolveNpmRecovery({ ...params, read }), /npm_recovery_source_invalid/);
  ref.object = { type: "commit", sha: source + "\nsource_commit=other" };
  assert.throws(() => resolveNpmRecovery({ ...params, read }), /npm_recovery_source_invalid/);
  ref.object.sha = source;
  comparison.merge_base_commit.sha = "b".repeat(40);
  assert.throws(() => resolveNpmRecovery({ ...params, read }), /not an ancestor/);
});
