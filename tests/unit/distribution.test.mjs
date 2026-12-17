import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { tempFixture } from "../helpers/temp-fixture.mjs";
import {
  buildDistribution,
  compareDirectories,
  injectSkillMetadata,
} from "../../scripts/lib/distribution.mjs";
import { validatePolicyArchitecture } from "../../scripts/lib/policy-bundle.mjs";
import { withoutDistributionMetadata } from "../../scripts/lib/skill-metadata.mjs";

function fixtureRoot() {
  const root = tempFixture("github-delivery-dist-test-");
  mkdirSync(join(root, "references"), { recursive: true });
  mkdirSync(join(root, "scripts", "lib"), { recursive: true });
  mkdirSync(join(root, "overrides", "babysit"), { recursive: true });
  mkdirSync(join(root, "tests", "evals"), { recursive: true });
  mkdirSync(join(root, "tests", "unit"), { recursive: true });
  mkdirSync(join(root, ".github", "workflows"), { recursive: true });
  writeFileSync(join(root, "SKILL.md"), "---\nname: github-delivery\ndescription: Merge and review GitHub pull requests.\n---\n\nRead `references/shared-rules.md`. Run `scripts/ship-gate.mjs`.\n");
  writeFileSync(join(root, "README.md"), "# github-delivery\r\n");
  writeFileSync(join(root, "LICENSE"), "MIT\n");
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "github-delivery", version: "0.1.0", private: true, type: "module", engines: { node: "^22 || ^24 || ^26" } }, null, 2) + "\n");
  writeFileSync(join(root, "references", "shared-rules.md"), "# Rules\r\n");
  writeFileSync(join(root, "scripts", "ship-gate.mjs"), "#!/usr/bin/env node\nconsole.log('ok');\n");
  writeFileSync(join(root, "scripts", "lib", "helper.mjs"), "export const ok = true;\n");
  writeFileSync(join(root, "overrides", "babysit", "SKILL.md"), "redirect\n");
  writeFileSync(join(root, "tests", "evals", "cases.jsonl"), "{\"id\":\"one\"}\n");
  writeFileSync(join(root, "tests", "worktree-locations.test.mjs"), "export const portable = true;\n");
  writeFileSync(join(root, "tests", "unit", "ignored.test.mjs"), "throw new Error('exclude');\n");
  writeFileSync(join(root, ".github", "workflows", "ignored.yml"), "name: ignored\n");
  return root;
}

test("injects Agent Skills metadata from package version", () => {
  const source = "---\nname: github-delivery\ndescription: Merge PRs.\n---\n\nBody\n";
  const result = injectSkillMetadata(source, { version: "0.1.0" });
  assert.match(result, /license: MIT/);
  assert.match(result, /compatibility: Requires Node\.js 22, 24, or 26/);
  assert.doesNotMatch(result, /Node\.js 20\+/);
  assert.match(result, /version: "0\.1\.0"/);
  assert.match(result, /repository: "https:\/\/github\.com\/Wibias\/github-delivery"/);
  assert.equal((result.match(/^---$/gm) || []).length, 2);
});

test("the packaged skill passes the same policy budget as the source", () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const out = mkdtempSync(join(tmpdir(), "github-delivery-budget-test-"));
  try {
    buildDistribution({ root, out, sourceCommit: "e".repeat(40) });
    const packaged = validatePolicyArchitecture({ root: join(out, "github-delivery") });
    assert.deepEqual(packaged.errors, []);
    assert.equal(packaged.metrics.skillBytes, validatePolicyArchitecture({ root }).metrics.skillBytes);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("only the exact generated metadata is excluded from the skill budget", () => {
  const source = "---\nname: github-delivery\ndescription: Merge PRs.\n---\n\nBody\n";
  const packaged = injectSkillMetadata(source, { version: "0.1.0" });
  assert.equal(withoutDistributionMetadata(packaged), source);
  assert.equal(withoutDistributionMetadata(packaged.replaceAll("\n", "\r\n")), source);
  for (const altered of [
    source,
    packaged.replace("license: MIT", "license: MIT plus extra text"),
    packaged.replace("  author: Wibias", "  author: Wibias\n  note: extra"),
    packaged.replace('version: "0.1.0"', 'version: "extra text"'),
    packaged.replace("\n---\n\nBody", "\nnote: extra\n---\n\nBody"),
  ]) {
    assert.equal(withoutDistributionMetadata(altered), altered);
  }
});

test("builds only runtime payload and normalizes text", () => {
  const root = fixtureRoot();
  const out = join(root, "artifacts");
  const result = buildDistribution({ root, out, sourceCommit: "a".repeat(40) });
  const paths = result.manifest.files.map((file) => file.path);
  assert.deepEqual(paths, [...paths].sort());
  assert(paths.includes("SKILL.md"));
  assert(paths.includes("tests/evals/cases.jsonl"));
  assert(paths.includes("tests/worktree-locations.test.mjs"));
  assert.equal(readFileSync(join(out, "github-delivery", "tests", "worktree-locations.test.mjs"), "utf8"), "export const portable = true;\n");
  assert(!paths.includes("tests/unit/ignored.test.mjs"));
  assert(!paths.includes(".github/workflows/ignored.yml"));
  assert.equal(readFileSync(join(out, "github-delivery", "README.md"), "utf8"), "# github-delivery\n");
  assert.match(readFileSync(join(out, "github-delivery", "SKILL.md"), "utf8"), /version: "0\.1\.0"/);
  assert.equal(readFileSync(join(out, "github-delivery-v0.1.0.zip")).subarray(0, 2).toString("hex"), "504b");
  assert.equal(readFileSync(join(out, "github-delivery-v0.1.0.tar.gz")).subarray(0, 2).toString("hex"), "1f8b");
  assert.match(readFileSync(join(out, "SHA256SUMS"), "utf8"), /github-delivery-v0\.1\.0\.zip/);
});

test("accepts references to bundled runtime directories", () => {
  const root = fixtureRoot();
  writeFileSync(join(root, "SKILL.md"), "---\nname: github-delivery\ndescription: Merge PRs.\n---\n\nUse `overrides/babysit`.\n");
  assert.doesNotThrow(() => buildDistribution({ root, out: join(root, "out"), sourceCommit: "d".repeat(40) }));
});

test("accepts trailing-slash references to bundled runtime directories", () => {
  const root = fixtureRoot();
  mkdirSync(join(root, "references", "policy"), { recursive: true });
  writeFileSync(join(root, "references", "policy", "mutation.md"), "# Mutation\n");
  writeFileSync(
    join(root, "SKILL.md"),
    "---\nname: github-delivery\ndescription: Merge PRs.\n---\n\nLoad policy modules from `references/policy/`.\n",
  );
  assert.doesNotThrow(() =>
    buildDistribution({ root, out: join(root, "out"), sourceCommit: "f".repeat(40) }),
  );
});

test("ignores references owned by another named skill", () => {
  const root = fixtureRoot();
  writeFileSync(join(root, "references", "shared-rules.md"), "Read `<ai-agent-security>/references/mcp-tool-security.md`.\n");
  assert.doesNotThrow(() => buildDistribution({ root, out: join(root, "out"), sourceCommit: "e".repeat(40) }));
});

test("fails when a bundled markdown file references a missing runtime resource", () => {
  const root = fixtureRoot();
  writeFileSync(join(root, "references", "shared-rules.md"), "Run `scripts/missing.mjs`.\n");
  assert.throws(() => buildDistribution({ root, out: join(root, "out"), sourceCommit: "b".repeat(40) }), /missing runtime reference: scripts\/missing\.mjs/);
});

test("two builds from the same commit are byte-identical", () => {
  const root = fixtureRoot();
  const first = join(root, "first");
  const second = join(root, "second");
  buildDistribution({ root, out: first, sourceCommit: "c".repeat(40) });
  buildDistribution({ root, out: second, sourceCommit: "c".repeat(40) });
  assert.deepEqual(compareDirectories(first, second), []);
});
