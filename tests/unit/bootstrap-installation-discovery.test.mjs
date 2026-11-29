import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { discoverInstallations } from "../../scripts/lib/bootstrap-cli.mjs";
import { runBootstrap } from "../../scripts/lib/bootstrap-command.mjs";

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), "github-delivery-discovery-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return realpathSync.native(home);
}

function target(home, host) {
  return join(home, host, "skills", "github-delivery");
}

function install(directory, { legacy = false } = {}) {
  mkdirSync(directory, { recursive: true });
  if (legacy) {
    writeFileSync(join(directory, "package.json"), JSON.stringify({ name: "github-delivery", version: "1.0.0" }));
    writeFileSync(join(directory, "SKILL.md"), "---\nname: github-delivery\n---\n");
    mkdirSync(join(directory, "scripts"));
    writeFileSync(join(directory, "scripts", "install-skill.mjs"), "// fixture\n");
  } else {
    writeFileSync(join(directory, "manifest.json"), JSON.stringify({
      schemaVersion: 1, kind: "github-delivery/distribution-manifest",
      name: "github-delivery", version: "1.10.1", files: [],
    }));
  }
}

function alias(directory, destination) {
  mkdirSync(dirname(directory), { recursive: true });
  symlinkSync(destination, directory, process.platform === "win32" ? "junction" : "dir");
}

test("shared skill junctions or symlinks are one physical installation for update, setup and doctor", async t => {
  const home = fixture(t);
  const primary = target(home, ".agents");
  install(primary);
  alias(target(home, ".claude"), primary);
  alias(target(home, ".cursor"), primary);
  const discover = () => discoverInstallations({ home });
  assert.deepEqual(discover(), [{ target: primary, valid: true, version: "1.10.1", reason: null }]);
  for (const [command, method] of [["update", "runBootstrapUpdate"], ["setup", "runBootstrapSetup"], ["doctor", "runBootstrapDoctor"]]) {
    const result = await runBootstrap([command], {
      discoverInstallations: discover,
      [method]: async options => options,
    });
    assert.equal(result.target, primary);
    if (command === "update") assert.equal(result.apply, false);
  }
});

test("alias-only discovery returns the physical target, not a replaceable junction", t => {
  const home = fixture(t);
  const physical = join(home, "shared", "github-delivery");
  install(physical);
  alias(target(home, ".agents"), physical);
  alias(target(home, ".claude"), physical);
  assert.deepEqual(discoverInstallations({ home }), [
    { target: physical, valid: true, version: "1.10.1", reason: null },
  ]);
});

test("legacy manifestless aliases are deduplicated and a dangling alias is ignored", t => {
  const home = fixture(t);
  const primary = target(home, ".agents");
  install(primary, { legacy: true });
  alias(target(home, ".claude"), primary);
  alias(target(home, ".cursor"), join(home, "missing"));
  assert.deepEqual(discoverInstallations({ home }), [{
    target: primary, valid: false, migratable: true, legacy: true,
    version: "1.0.0", reason: "legacy_manifestless",
  }]);
});

test("distinct installations with identical manifests remain ambiguous and are named", async t => {
  const home = fixture(t);
  const first = target(home, ".agents");
  const second = target(home, ".codex");
  install(first);
  install(second);
  alias(target(home, ".claude"), first);
  const discover = options => discoverInstallations({ home, ...options });
  assert.deepEqual(discover().map(entry => entry.target), [first, second]);
  for (const [command, method] of [["update", "runBootstrapUpdate"], ["setup", "runBootstrapSetup"], ["doctor", "runBootstrapDoctor"]]) {
    await assert.rejects(runBootstrap([command], {
      discoverInstallations: discover,
      [method]: async () => assert.fail("must not select an ambiguous installation"),
    }), error => error.message.includes("bootstrap_installation_ambiguous")
      && error.message.includes(first) && error.message.includes(second)
      && error.message.includes("--target"));
  }
  const selected = await runBootstrap(["update", "--target", second], {
    discoverInstallations: discover,
    runBootstrapUpdate: async options => options,
  });
  assert.equal(selected.target, second);
  assert.equal(selected.apply, false);
});

test("failed physical resolution cannot collapse distinct candidates", t => {
  const home = fixture(t);
  const first = target(home, ".agents");
  const second = target(home, ".codex");
  install(first);
  install(second);
  assert.deepEqual(discoverInstallations({
    home,
    realpath() { throw new Error("resolution unavailable"); },
  }).map(entry => entry.target), [first, second]);
});
