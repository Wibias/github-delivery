import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  DEFAULT_PUBLISH_VERIFY_DELAYS_MS,
  parsePackIntegrity,
  publishedPackageIntegrity,
  publishedPackageVersion,
  verifyPublishedPackageIntegrity,
} from "../../scripts/publish-npm-idempotent.mjs";

const SPEC = "github-delivery@0.8.0";
const INTEGRITY = "sha512-expected";

test("post-publish verification retries missing registry metadata until integrity appears", () => {
  const observed = [null, null, INTEGRITY];
  const sleeps = [];
  const result = verifyPublishedPackageIntegrity({
    npmCli: "npm-cli.js",
    spec: SPEC,
    expectedIntegrity: INTEGRITY,
    delaysMs: [10, 20, 30],
    sleep: (milliseconds) => sleeps.push(milliseconds),
    lookup: () => observed.shift(),
  });

  assert.equal(result, INTEGRITY);
  assert.deepEqual(sleeps, [10, 20]);
});

test("post-publish verification fails immediately on a visible integrity mismatch", () => {
  const sleeps = [];
  assert.throws(
    () => verifyPublishedPackageIntegrity({
      npmCli: "npm-cli.js",
      spec: SPEC,
      expectedIntegrity: INTEGRITY,
      delaysMs: [10, 20],
      sleep: (milliseconds) => sleeps.push(milliseconds),
      lookup: () => "sha512-different",
    }),
    /npm_publish_verification_failed:github-delivery@0\.8\.0: expected sha512-expected, observed sha512-different/,
  );
  assert.deepEqual(sleeps, []);
});

test("post-publish verification remains fail-visible after the bounded visibility window", () => {
  const sleeps = [];
  assert.throws(
    () => verifyPublishedPackageIntegrity({
      npmCli: "npm-cli.js",
      spec: SPEC,
      expectedIntegrity: INTEGRITY,
      delaysMs: [10, 20],
      sleep: (milliseconds) => sleeps.push(milliseconds),
      lookup: () => null,
    }),
    /npm_publish_verification_failed:github-delivery@0\.8\.0: expected sha512-expected, observed missing/,
  );
  assert.deepEqual(sleeps, [10, 20]);
});

test("default propagation retry budget is bounded to one minute", () => {
  assert.equal(
    DEFAULT_PUBLISH_VERIFY_DELAYS_MS.reduce((sum, delay) => sum + delay, 0),
    60_000,
  );
});


test("fresh publish verification may defer missing registry metadata after the bounded window", () => {
  const sleeps = [];
  const result = verifyPublishedPackageIntegrity({
    npmCli: "npm-cli.js",
    spec: SPEC,
    expectedIntegrity: INTEGRITY,
    delaysMs: [10, 20],
    sleep: (milliseconds) => sleeps.push(milliseconds),
    lookup: () => null,
    allowMissingAfterRetries: true,
  });

  assert.equal(result, null);
  assert.deepEqual(sleeps, [10, 20]);
});

test("deferred fresh-publish verification still fails on a visible integrity mismatch", () => {
  assert.throws(
    () => verifyPublishedPackageIntegrity({
      npmCli: "npm-cli.js",
      spec: SPEC,
      expectedIntegrity: INTEGRITY,
      delaysMs: [10, 20],
      sleep: () => {},
      lookup: () => "sha512-different",
      allowMissingAfterRetries: true,
    }),
    /npm_publish_verification_failed:github-delivery@0\.8\.0: expected sha512-expected, observed sha512-different/,
  );
});

test("reads npm 11 array and npm 12 keyed pack output for one package", () => {
  const row = { name: "@acme/product", integrity: "sha512-YWJjZA==" };
  assert.equal(parsePackIntegrity(JSON.stringify([row])), row.integrity);
  assert.equal(parsePackIntegrity(JSON.stringify({ [row.name]: row })), row.integrity);
});

test("rejects ambiguous, invalid, or mismatched pack output", () => {
  const row = { name: "product", integrity: "sha512-YWJjZA==" };
  for (const payload of [[row, row], { product: row, other: row }, { other: row }, { product: { ...row, integrity: "not-an-integrity" } }, {}]) {
    assert.throws(() => parsePackIntegrity(JSON.stringify(payload)), /npm_pack_integrity_missing/);
  }
  assert.throws(() => parsePackIntegrity("malformed"), /npm_pack_integrity_missing/);
});

test("exact registry lookups accept npm 12 singleton arrays and reject ambiguity", t => {
  const root = mkdtempSync(join(tmpdir(), "gd-npm-view-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cli = join(root, "npm-cli.cjs");
  writeFileSync(cli, `
    const [command, spec, field] = process.argv.slice(2);
    if (command !== "view") process.exit(1);
    const value = field === "version" ? "12.2.3" : "sha512-YWJjZA==";
    if (spec === "missing@1.2.3") {
      console.error("npm error code E404");
      process.exit(1);
    }
    const result = spec === "npm@12.2.3" ? [value] : [value, value];
    console.log(JSON.stringify(result));
  `);
  assert.equal(publishedPackageVersion(cli, "npm@12.2.3"), "12.2.3");
  assert.equal(publishedPackageIntegrity(cli, "npm@12.2.3"), "sha512-YWJjZA==");
  assert.throws(() => publishedPackageVersion(cli, "ambiguous@12.2.3"), /npm_published_version_invalid/);
  assert.throws(() => publishedPackageIntegrity(cli, "ambiguous@12.2.3"), /npm_published_integrity_invalid/);
  assert.equal(publishedPackageIntegrity(cli, "missing@1.2.3"), null);
});
