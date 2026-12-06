import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { verifyPublishingTree } from "../../scripts/verify-npm-publish-tree.mjs";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "gd-publish-tree-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const packages = {
    "node_modules/npm": { version: "12.0.0" },
    "node_modules/npm/node_modules/tar": { version: "8.0.0" },
    "node_modules/npm/node_modules/glob": { version: "14.0.0" },
    "node_modules/npm/node_modules/minimatch": { version: "11.0.0" },
  };
  function install(path, version) {
    mkdirSync(join(root, path), { recursive: true });
    writeFileSync(join(root, path, "package.json"), JSON.stringify({
      name: path.split("/").at(-1), version,
    }));
  }
  writeFileSync(join(root, "package-lock.json"), JSON.stringify({
    packages: { "": { devDependencies: { npm: "12.0.0" } }, ...packages },
  }));
  for (const [path, value] of Object.entries(packages)) install(path, value.version);
  return { root, install };
}

test("installed publishing versions match every tracked locked copy", t => {
  const { root } = fixture(t);
  assert.equal(Object.keys(verifyPublishingTree(root)).length, 4);
});

test("rejects a stale installed bundle despite a newer lockfile", t => {
  const { root, install } = fixture(t);
  install("node_modules/npm/node_modules/tar", "7.5.22");
  assert.throws(() => verifyPublishingTree(root), /version_mismatch:.*tar/);
});

test("rejects a second untracked nested vulnerable copy", t => {
  const { root, install } = fixture(t);
  install("node_modules/npm/node_modules/glob/node_modules/minimatch", "10.2.5");
  assert.throws(() => verifyPublishingTree(root), /unlocked:.*minimatch/);
});

test("rejects an absent locked bundle", t => {
  const { root } = fixture(t);
  rmSync(join(root, "node_modules/npm/node_modules/glob"), { recursive: true });
  assert.throws(() => verifyPublishingTree(root), /version_mismatch:.*glob/);
});
