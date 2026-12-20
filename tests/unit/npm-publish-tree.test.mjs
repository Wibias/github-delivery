import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { verifyPublishingTree } from "../../scripts/verify-npm-publish-tree.mjs";

const source = new URL("../../.github/npm-publish/", import.meta.url);

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "gd-publish-tree-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const lock = JSON.parse(readFileSync(new URL("package-lock.json", source)));
  const name = "@pnpm/exe.linux-x64";
  const version = lock.packages["node_modules/" + name].version;
  const dir = join(root, "node_modules", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(root, "package.json"), readFileSync(new URL("package.json", source)));
  const save = () => writeFileSync(join(root, "package-lock.json"), JSON.stringify(lock));
  save();
  const install = (v) => writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version: v }));
  install(version);
  return { root, dir, lock, save, install };
}

test("the publisher locks only the two native executables at the same exact version", () => {
  const pkg = JSON.parse(readFileSync(new URL("package.json", source)));
  const lock = JSON.parse(readFileSync(new URL("package-lock.json", source)));
  assert.deepEqual(Object.keys(pkg.optionalDependencies).sort(), ["@pnpm/exe.linux-x64", "@pnpm/exe.win32-x64"]);
  assert.equal(new Set(Object.values(pkg.optionalDependencies)).size, 1);
  assert.deepEqual(Object.keys(lock.packages).sort(), ["", "node_modules/@pnpm/exe.linux-x64", "node_modules/@pnpm/exe.win32-x64"]);
  for (const [name, version] of Object.entries(pkg.optionalDependencies)) {
    assert.match(version, /^\d+\.\d+\.\d+$/);
    const entry = lock.packages["node_modules/" + name];
    assert.equal(entry.version, version);
    assert.equal(entry.resolved, "https://registry.npmjs.org/" + name + "/-/" + name.slice(6) + "-" + version + ".tgz");
    assert.match(entry.integrity, /^sha512-/);
  }
});

test("rejects a stale install, an absent native executable and an unsupported platform", t => {
  const { root, install } = fixture(t);
  const target = { platform: "linux", arch: "x64" };
  assert.throws(() => verifyPublishingTree(root, target), /publishing_executable_missing/);
  install("0.0.1");
  assert.throws(() => verifyPublishingTree(root, target), /publishing_dependency_version_mismatch/);
  assert.throws(() => verifyPublishingTree(root, { ...target, arch: "arm64" }), /publishing_platform/);
});

test("requires exactly the selected executable with its canonical registry pin", t => {
  const { root, dir, lock, save } = fixture(t);
  const target = { platform: "linux", arch: "x64" };
  const executable = join(dir, "pnpm");
  writeFileSync(executable, "");
  assert.equal(verifyPublishingTree(root, target).executable, executable);
  lock.packages["node_modules/@pnpm/exe.win32-x64"].resolved = "https://example.invalid/cli.tgz";
  save();
  assert.throws(() => verifyPublishingTree(root, target), /publishing_lock_invalid/);
});

test("rejects additional locked dependencies", t => {
  const { root, lock, save } = fixture(t);
  lock.packages["node_modules/npm"] = { version: "12.2.3" };
  save();
  assert.throws(() => verifyPublishingTree(root, { platform: "linux", arch: "x64" }), /publishing_lock_invalid/);
});

for (const path of ["npm", "@pnpm/extra", "@pnpm/exe.linux-x64/node_modules/tar"]) {
  test("rejects untracked installation " + path, t => {
    const { root } = fixture(t);
    mkdirSync(join(root, "node_modules", path), { recursive: true });
    assert.throws(() => verifyPublishingTree(root, { platform: "linux", arch: "x64" }), /publishing_dependency_unlocked/);
  });
}
