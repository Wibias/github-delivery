import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";

import { boundedExecFileSync } from "../../scripts/lib/subprocess-policy.mjs";

test("bounded text reader preserves literal argv", () => {
  const argv = ["space here", "&", "|", "%PATH%", "^", 'x"y', "a;b"];
  const output = boundedExecFileSync(process.execPath, [
    "-e", "console.log(JSON.stringify(process.argv.slice(1)))", "--", ...argv,
  ], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  assert.deepEqual(JSON.parse(output), argv);
});

test("bounded text reader retains error status, stdout and stderr", () => {
  assert.throws(() => boundedExecFileSync(process.execPath, [
    "-e", 'console.log("out"); console.error("err"); process.exitCode = 7;',
  ], { encoding: "utf8" }), error =>
    error.status === 7 && error.stdout.includes("out") && error.stderr.includes("err"));
});

test("bounded text reader propagates launch errors", () => {
  const expected = new Error("launch failed");
  expected.code = "ENOENT";
  assert.throws(() => boundedExecFileSync("git", [], {}, {
    platform: "linux", spawn: () => ({ error: expected, status: null, stdout: null, stderr: null }),
  }), error => error === expected && error.code === "ENOENT");
});

test("bounded reader preserves explicit window visibility while forcing direct argv", () => {
  let seen;
  const output = boundedExecFileSync("git", ["--version"], { windowsHide: false, shell: true }, {
    platform: "linux",
    spawn(command, args, options) {
      seen = options;
      return { status: 0, stdout: "git version", stderr: "" };
    },
  });
  assert.equal(output, "git version");
  assert.equal(seen.windowsHide, false);
  assert.equal(seen.shell, false);
  assert.ok(seen.timeout > 0);
});

test("Windows resolves native git and gh without executing PATH batch shims", {
  skip: process.platform !== "win32",
}, () => {
  const dir = mkdtempSync(join(tmpdir(), "gd-readonly-shim-"));
  const marker = join(dir, "executed.txt");
  try {
    for (const command of ["git", "gh"]) {
      writeFileSync(join(dir, command + ".cmd"), '@echo off\r\necho executed>"' + marker + '"\r\n');
    }
    const env = { ...process.env };
    const pathKey = Object.keys(env).find(key => key.toLowerCase() === "path") ?? "Path";
    env[pathKey] = dir + delimiter + (env[pathKey] ?? "");
    for (const command of ["git", "gh"]) {
      const output = boundedExecFileSync(command, ["--version"], { encoding: "utf8", env });
      assert.match(output, new RegExp("^" + command + " version", "i"));
      assert.equal(existsSync(marker), false);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
