import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { tempFixture } from "../helpers/temp-fixture.mjs";

const helper = new URL("../helpers/temp-fixture.mjs", import.meta.url).href;

for (const mode of ["success", "failure", "timeout", "abort"]) {
  test("test fixtures are scoped to their creator on " + mode, () => {
    const root = tempFixture("gd-fixture-proof-");
    const sibling = join(root, "github-delivery-install-test-abcdef");
    mkdirSync(sibling);
    writeFileSync(join(sibling, "keep"), "untouched");

    const script = `
      import { writeFileSync } from "node:fs";
      import { join } from "node:path";
      import test from "node:test";
      import { tempFixture } from ${JSON.stringify(helper)};

      const mode = ${JSON.stringify(mode)};
      const setup = tempFixture("gd-setup-");
      const controller = new AbortController();
      test("inner", { signal: controller.signal, timeout: 100 }, async () => {
        writeFileSync(join(setup, "sentinel"), "ok");
        for (let i = 0; i < 2; i++) {
          const dir = tempFixture("github-delivery-install-test-");
          writeFileSync(join(dir, "test.json"), "{}");
        }
        console.log("created fixtures");
        if (mode === "failure") throw new Error("expected fixture failure");
        if (mode === "abort") controller.abort();
        if (mode === "timeout") await new Promise(resolve => setTimeout(resolve, 250));
      });
    `;
    const env = { ...process.env, TMPDIR: root, TMP: root, TEMP: root };
    delete env.NODE_TEST_CONTEXT;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      env, encoding: "utf8", timeout: 10_000, windowsHide: true,
    });
    assert.ifError(run.error);
    assert.match(run.stdout, /created fixtures/);
    assert.equal(run.status, mode === "success" ? 0 : 1, run.stdout + run.stderr);
    assert.deepEqual(readdirSync(root), ["github-delivery-install-test-abcdef"]);
    assert.equal(readFileSync(join(sibling, "keep"), "utf8"), "untouched");
  });
}

test("test fixture prefixes cannot select a parent directory", () => {
  assert.throws(() => tempFixture("../outside-"), /invalid fixture prefix/);
});
