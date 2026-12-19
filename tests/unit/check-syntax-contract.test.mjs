import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { syntaxCheckTargets } from "../../scripts/check-syntax.mjs";
import { boundedSpawnSync } from "../../scripts/lib/subprocess-policy.mjs";
import { tempFixture } from "../helpers/temp-fixture.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const checker = join(ROOT, "scripts", "check-syntax.mjs");

test("the checker can be imported without a process entry file", () => {
  const source = `import ${JSON.stringify(pathToFileURL(checker).href)};`;
  const run = boundedSpawnSync(process.execPath, ["--input-type=module", "-e", source], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
});

test("syntax checks never execute or resolve imports and retain all failure locations", () => {
  const cwd = tempFixture("gd-syntax-");
  mkdirSync(join(cwd, "scripts"));
  mkdirSync(join(cwd, "tests", "unit"), { recursive: true });
  const check = () => boundedSpawnSync(process.execPath, [checker], { cwd, encoding: "utf8" });
  writeFileSync(join(cwd, "scripts", "valid.mjs"),
    "#!/usr/bin/env node\nimport './absent.mjs';\nawait Promise.resolve();\nprocess.exit(42);\n");
  const valid = check();
  assert.equal(valid.status, 0, valid.stderr);
  writeFileSync(join(cwd, "scripts", "broken.mjs"), "// comment\nexport const = 1;");
  writeFileSync(join(cwd, "tests", "unit", "conflict.mjs"), "const a = 1;\nexport { a };\nexport { a };");
  const invalid = check();
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /broken\.mjs:2/);
  assert.match(invalid.stderr, /conflict\.mjs:3/);
});

test("syntax checker covers runtime modules and all unit tests", () => {
  const targets = syntaxCheckTargets(ROOT);
  for (const expected of [
    "scripts/github-mutate.mjs",
    "scripts/lib/mutation-document-execution.mjs",
    "scripts/lib/mutation-execution-context.mjs",
    "tests/unit/mutation-document-execution.test.mjs",
    "tests/unit/authority-runtime-defaults.test.mjs",
    "tests/unit/token-efficient-workflow-contract.test.mjs",
    "tests/unit/github-mutate-entrypoint.test.mjs",
    "tests/unit/check-syntax-contract.test.mjs",
  ]) {
    assert.ok(targets.includes(expected), expected);
  }
  assert.equal(new Set(targets).size, targets.length);
  assert.ok(targets.every((path) => path.endsWith(".mjs")));
});
