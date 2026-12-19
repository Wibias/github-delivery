import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

import { resolveNpmCli } from "../../scripts/lib/npm-cli.mjs";
import { parseNpmPackJson } from "../../scripts/lib/npm-pack-json.mjs";
import { boundedSpawnSync } from "../../scripts/lib/subprocess-policy.mjs";

const ROOT = resolve(import.meta.dirname, "../..");

const REQUIRED_RUNTIME = new Set([
  "scripts/github-delivery-cli.mjs",
  "scripts/grok-trace.mjs",
  "scripts/grok-with-debug-trace.mjs",
  "scripts/cursor-trace.mjs",
  "scripts/cursor-with-debug-trace.mjs",
  "scripts/codex-trace.mjs",
  "scripts/codex-with-watchdog.mjs",
  "scripts/install-codex-watchdog-hooks.mjs",
  "scripts/install-skill.mjs",
  "scripts/local-ci-receipt.mjs",
  "scripts/windows-install-locks.ps1",
  "scripts/lib/agent-debug-trace.mjs",
  "scripts/lib/agent-trace-launcher.mjs",
  "scripts/lib/authority-host-client.mjs",
  "scripts/lib/authority-host-install.mjs",
  "scripts/lib/authority-host-release.mjs",
  "scripts/lib/bootstrap-cli.mjs",
  "scripts/lib/bootstrap-command.mjs",
  "scripts/lib/bootstrap-install.mjs",
  "scripts/lib/bootstrap-maintenance.mjs",
  "scripts/lib/codex-app-server-watchdog-proxy.mjs",
  "scripts/lib/codex-debug-trace.mjs",
  "scripts/lib/codex-native-memory-drift.mjs",
  "scripts/lib/codex-progress-watchdog.mjs",
  "scripts/lib/codex-watchdog-remote-bridge.mjs",
  "scripts/lib/cursor-debug-trace.mjs",
  "scripts/lib/direct-execution.mjs",
  "scripts/lib/distribution.mjs",
  "scripts/lib/grok-debug-trace.mjs",
  "scripts/lib/grok-trace-launcher.mjs",
  "scripts/lib/install-lock.mjs",
  "scripts/lib/installation-backups.mjs",
  "scripts/lib/local-ci-evidence.mjs",
  "scripts/lib/release-path-identity.mjs",
  "scripts/lib/skill-metadata.mjs",
  "scripts/lib/release-self-update.mjs",
  "scripts/lib/subprocess-policy.mjs",
  "scripts/lib/release-zip.mjs",
  "scripts/lib/stable-release-update.mjs",
  "scripts/lib/structured-debug-cli.mjs",
  "scripts/lib/trace-analyze.mjs",
  "scripts/lib/update-user-experience.mjs",
  "scripts/lib/user-config.mjs",
  "scripts/lib/watchdog-activation.mjs",
  "scripts/lib/windows-install-locks.mjs",
  "scripts/lib/watchdog-investigation-progress.mjs",
  "scripts/lib/agent-progress-watchdog.mjs",
  "scripts/lib/watchdog-progress-classifier.mjs",
  "scripts/lib/watchdog-evidence-registry.mjs",
]);

const ALWAYS_ALLOWED = new Set([
  "LICENSE",
  "README.md",
  "package.json",
]);

function runNpm(args, cwd = ROOT) {
  return boundedSpawnSync(process.execPath, [resolveNpmCli(), ...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    env: {
      ...process.env,
      npm_config_audit: "false",
      npm_config_fund: "false",
    },
  });
}

function dryRunPack() {
  const result = runNpm(["pack", "--dry-run", "--json", "--ignore-scripts"]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const [pack] = parseNpmPackJson(result.stdout);
  assert(pack, "npm pack returned no package metadata");
  return pack;
}

test("npm pack parser accepts npm 11 array and npm 12 keyed-object output", () => {
  const pack = {
    name: "github-delivery",
    version: "0.5.0",
    files: [{ path: "package.json" }],
  };
  assert.deepEqual(parseNpmPackJson(JSON.stringify([pack])), [pack]);
  assert.deepEqual(parseNpmPackJson(JSON.stringify({ "github-delivery": pack })), [pack]);
});

test("package metadata exposes only the supported public CLI entrypoints", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));

  assert.equal(pkg.name, "github-delivery");
  assert.equal(pkg.private, undefined);
  assert.deepEqual(pkg.bin, {
    "github-delivery": "scripts/github-delivery-cli.mjs",
    "grok-trace": "scripts/grok-trace.mjs",
    "cursor-trace": "scripts/cursor-trace.mjs",
    "codex-trace": "scripts/codex-trace.mjs",
  });
  assert.equal(pkg.license, "MIT");
  assert.deepEqual(pkg.repository, {
    type: "git",
    url: "git+https://github.com/Wibias/github-delivery.git",
  });
  assert.equal(pkg.publishConfig?.access, "public");
  assert.equal(pkg.publishConfig?.registry, "https://registry.npmjs.org/");
  assert.equal(pkg.dependencies, undefined);
  for (const key of ["preinstall", "install", "postinstall"]) {
    assert.equal(pkg.scripts?.[key], undefined, `${key} lifecycle script must not exist`);
  }
  assert.equal(pkg.scripts?.["package:check"], "node scripts/validate-npm-package.mjs");
  assert.match(pkg.scripts?.check || "", /package:check/);
});

test("package validator spawns npm through node, not a Windows shell", () => {
  const source = readFileSync(join(ROOT, "scripts", "validate-npm-package.mjs"), "utf8");
  assert.doesNotMatch(source, /npm\.cmd/);
  assert.doesNotMatch(source, /shell:\s*true/);
  assert.match(source, /resolveNpmCli/);
  assert.match(source, /process\.execPath/);
});

test("npm pack contains only supported runtime files plus npm's mandatory docs/metadata", () => {
  const pack = dryRunPack();
  const paths = new Set(pack.files.map((entry) => entry.path));

  for (const path of [...REQUIRED_RUNTIME, ...ALWAYS_ALLOWED]) {
    assert(paths.has(path), `missing packed path: ${path}`);
  }
  for (const path of paths) {
    assert(
      REQUIRED_RUNTIME.has(path) || ALWAYS_ALLOWED.has(path),
      `unexpected packed path: ${path}`,
    );
  }
});

test("repository package validator accepts the exact packed runtime surface", () => {
  const result = boundedSpawnSync(process.execPath, [join(ROOT, "scripts", "validate-npm-package.mjs")], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test("a real packed tarball runs supported entrypoints after an offline local install", () => {
  const root = mkdtempSync(join(tmpdir(), "github-delivery-npm-package-test-"));
  try {
    const packDir = join(root, "packed files");
    const installDir = join(root, "offline install");
    mkdirSync(packDir, { recursive: true });
    writeFileSync(join(root, "package.json"), "{}\n", "utf8");

    const packResult = runNpm([
      "pack",
      "--json",
      "--ignore-scripts",
      "--pack-destination",
      packDir,
    ]);
    assert.equal(packResult.status, 0, packResult.stderr || packResult.stdout);
    const [pack] = parseNpmPackJson(packResult.stdout);
    const tarball = join(packDir, pack.filename);

    const installResult = runNpm([
      "install",
      "--offline",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--package-lock=false",
      "--prefix",
      installDir,
      tarball,
    ], root);
    assert.equal(installResult.status, 0, installResult.stderr || installResult.stdout);

    const cli = join(
      installDir,
      "node_modules",
      "github-delivery",
      "scripts",
      "github-delivery-cli.mjs",
    );
    const help = boundedSpawnSync(process.execPath, [cli, "--help"], {
      cwd: root,
      encoding: "utf8",
    });
    assert.equal(help.status, 0, help.stderr || help.stdout);
    assert.match(help.stdout, /github-delivery update/);
    assert.match(help.stdout, /guided setup/i);

    const trace = boundedSpawnSync(process.execPath, [cli, "trace-analyze", "-", "--json"], {
      cwd: root,
      encoding: "utf8",
      input: '{"type":"item_started","itemType":"read_file"}\n',
    });
    assert.equal(trace.status, 0, trace.stderr);
    assert.equal(JSON.parse(trace.stdout).toolCalls, 1);

    const grokTrace = join(
      installDir,
      "node_modules",
      "github-delivery",
      "scripts",
      "grok-trace.mjs",
    );
    const grokTraceUsage = boundedSpawnSync(process.execPath, [grokTrace], {
      cwd: root,
      encoding: "utf8",
    });
    assert.equal(grokTraceUsage.status, 1);
    assert.match(grokTraceUsage.stderr, /grok-trace requires a prompt or --prompt-file/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
