import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { encodeAuthorityFrame, decodeAuthorityFrame } from "../../scripts/lib/authority-host-client.mjs";

import {
  boundedSpawnSync,
  DEFAULT_SUBPROCESS_KILL_SIGNAL,
} from "../../scripts/lib/subprocess-policy.mjs";

test("a stubborn child cannot outlive the bounded subprocess deadline", () => {
  const started = Date.now();
  const result = boundedSpawnSync(
    process.execPath,
    [
      "-e",
      "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);",
    ],
    { encoding: "utf8", timeout: 200 },
  );
  const elapsed = Date.now() - started;

  assert.equal(DEFAULT_SUBPROCESS_KILL_SIGNAL, "SIGKILL");
  assert.equal(result?.error?.code, "ETIMEDOUT");
  assert.match(String(result.stderr || ""), /subprocess_timeout/);
  assert.ok(elapsed < 5_000, `subprocess exceeded hard deadline budget: ${elapsed}ms`);
});

test("bounded Linux subprocess preserves binary authority frames, environment, exit and output bounds", { skip: process.platform !== "linux" }, () => {
  const request = { protocol: "github-delivery-authority/1", id: "fixture", method: "status", params: {} };
  const framed = encodeAuthorityFrame(request);
  const options = { input: framed, timeout: 2_000, maxBuffer: 256 * 1024 + 4,
    env: { PATH: "/usr/bin:/bin", LANG: "C" }, cwd: "/", stdio: ["pipe", "pipe", "pipe"] };
  const echo = boundedSpawnSync(process.execPath, ["-e",
    "if (process.cwd() !== '/' || process.env.LANG !== 'C' || process.env.PATH !== '/usr/bin:/bin') process.exit(9); process.stdin.pipe(process.stdout);"], options);
  assert.equal(echo.status, 0, String(echo.stderr));
  assert.ok(Buffer.isBuffer(echo.stdout));
  assert.deepEqual(echo.stdout, framed);
  assert.deepEqual(decodeAuthorityFrame(echo.stdout), request);
  const rejected = boundedSpawnSync(process.execPath, ["-e", "process.exit(3)"], options);
  assert.equal(rejected.status, 3);
  const overflow = boundedSpawnSync(process.execPath, ["-e", "process.stdout.write(Buffer.alloc(300000))"], options);
  assert.equal(overflow.error?.code, "ENOBUFS");
});

test("direct spawn rejects a reconstructed shell and copies argv off the caller array", () => {
  const calls = [];
  const args = ["--repo", "Wibias/github-delivery"];
  boundedSpawnSync("gh", args, { shell: true, encoding: "utf8" }, {
    platform: "linux",
    spawn(command, argv, options) {
      calls.push({ command, argv, options });
      return { status: 0, stdout: "", stderr: "" };
    },
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, "gh");
  assert.deepEqual(calls[0].argv, ["--repo", "Wibias/github-delivery"]);
  assert.notEqual(calls[0].argv, args);
  assert.equal(calls[0].options.shell, false);
  assert.throws(
    () => boundedSpawnSync("gh", ["ok", 1], {}, { platform: "linux", spawn() { throw new Error("must not spawn"); } }),
    /subprocess_arg_invalid:1/,
  );
});

test("canonical mutation and GitHub retry entrypoints do not fall back to raw spawnSync", () => {
  const mutate = readFileSync(
    new URL("../../scripts/github-mutate.mjs", import.meta.url),
    "utf8",
  );
  const retry = readFileSync(
    new URL("../../scripts/lib/github-retry.mjs", import.meta.url),
    "utf8",
  );

  assert.doesNotMatch(mutate, /from\s+["']node:child_process["']/);
  assert.match(mutate, /runner:\s*boundedSpawnSync/);
  assert.doesNotMatch(retry, /from\s+["']node:child_process["']/);
  assert.match(retry, /runner\s*=\s*boundedSpawnSync/);
});

test("remaining GitHub and Git helper entrypoints do not fall back to raw spawnSync", () => {
  const files = [
    "scripts/actions-ship-gate-snapshot.mjs",
    "scripts/capability-inventory.mjs",
    "scripts/check-syntax.mjs",
    "scripts/ci-forensics.mjs",
    "scripts/cleanup-live-github-fixture.mjs",
    "scripts/github-authorize.mjs",
    "scripts/lib/authority-host-client.mjs",
    "scripts/lib/authority-host-install.mjs",
    "scripts/lib/bootstrap-cli.mjs",
    "scripts/lib/release-self-update.mjs",
    "scripts/lib/review-scope.mjs",
    "scripts/lib/verdict-publication.mjs",
    "scripts/live-github-fixture.mjs",
    "scripts/publish-npm-idempotent.mjs",
    "scripts/runtime-capabilities.mjs",
    "scripts/validate-npm-package.mjs",
    "scripts/verify-existing-release.mjs",
    "scripts/verify-live-fixture-token.mjs",
    "scripts/verify-live-repository-policy.mjs",
    "scripts/verify-pr-head.mjs",
    "scripts/verify-verdict-published.mjs",
  ];

  for (const relative of files) {
    const source = readFileSync(new URL(`../../${relative}`, import.meta.url), "utf8");
    assert.doesNotMatch(
      source,
      /import\s*\{[^}]*\bspawnSync\b[^}]*\}\s*from\s*["']node:child_process["']/,
      relative,
    );
    assert.match(source, /boundedSpawnSync/, relative);
  }
});


test("read-only stack, work status and repository context use the shared bounded text reader", () => {
  for (const relative of ["scripts/inspect-stack.mjs", "scripts/open-work-status.mjs", "scripts/repository-context.mjs"]) {
    const source = readFileSync(new URL("../../" + relative, import.meta.url), "utf8");
    assert.doesNotMatch(source, /from\s+["']node:child_process["']/);
    assert.match(source, /boundedExecFileSync\(/);
  }
});
