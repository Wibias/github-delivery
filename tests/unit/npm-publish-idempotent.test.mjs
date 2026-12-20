import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  DEFAULT_PUBLISH_VERIFY_DELAYS_MS,
  parsePackIntegrity,
  publishNpmIdempotent,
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
    npmCli: "pnpm",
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
      npmCli: "pnpm",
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
      npmCli: "pnpm",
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

test("the default verification window covers npm making the checksum visible after 80 seconds", () => {
  let elapsed = 0;
  const result = verifyPublishedPackageIntegrity({
    npmCli: "pnpm",
    spec: SPEC,
    expectedIntegrity: INTEGRITY,
    sleep: milliseconds => { elapsed += milliseconds; },
    lookup: () => elapsed < 80_000 ? null : INTEGRITY,
  });

  assert.equal(result, INTEGRITY);
  assert.ok(elapsed >= 80_000 && elapsed <= 110_000);
});

test("default propagation waits are bounded to ten minutes", () => {
  assert.equal(
    DEFAULT_PUBLISH_VERIFY_DELAYS_MS.reduce((sum, delay) => sum + delay, 0),
    600_000,
  );
});


test("existing version checks can distinguish missing registry metadata after the bounded window", () => {
  const sleeps = [];
  const result = verifyPublishedPackageIntegrity({
    npmCli: "pnpm",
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

test("existing version checks fail on a visible integrity mismatch", () => {
  assert.throws(
    () => verifyPublishedPackageIntegrity({
      npmCli: "pnpm",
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

const registry = "https://registry.npmjs.org/";
const missing = spec => ({
  status: 1,
  stdout: JSON.stringify({ error: {
    code: "ERR_PNPM_PACKAGE_NOT_FOUND",
    message: "No matching version found for " + spec,
  } }),
});

test("only an explicit missing version permits publishing", () => {
  for (const lookup of [publishedPackageVersion, publishedPackageIntegrity]) {
    assert.equal(lookup("pnpm", SPEC, () => missing(SPEC)), null);
    for (const result of [
      missing("other@0.8.0"), { status: 1, stderr: "404 not found" },
      { status: 1, stdout: '{"error":{"code":"ERR_PNPM_FETCH_403"}}' },
      { status: 0, stdout: "" }, { status: 0, stdout: '["a","b"]' },
    ]) {
      assert.throws(() => lookup("pnpm", SPEC, () => result), /npm_(command_failed|published_)/);
    }
  }
});

function publisherFixture(t, { existing, tamper, files, version = "0.8.0", sleep, afterPublish } = {}) {
  const root = mkdtempSync(join(tmpdir(), "gd-npm-publish-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const pkg = {
    name: "github-delivery", version, files: ["entry.js"],
    publishConfig: { access: "public", registry },
  };
  writeFileSync(join(root, "package.json"), JSON.stringify(pkg));
  const integrity = "sha512-" + createHash("sha512").update("archive").digest("base64");
  const calls = [];
  let archive;
  let published = false;
  function spawn(cli, args, { cwd }) {
    assert.equal(cli, "pnpm");
    calls.push(args[0]);
    if (args[0] === "pack") {
      assert.equal(cwd, root);
      assert.ok(args.includes("--ignore-scripts"));
      archive = join(args[args.indexOf("--pack-destination") + 1], "github-delivery-" + version + ".tgz");
      writeFileSync(archive, tamper ? "changed" : "archive");
      return { status: 0, stdout: JSON.stringify({
        name: pkg.name, version, filename: archive, integrity,
        files: (files ?? ["LICENSE", "README.md", "package.json", "entry.js"]).map(path => ({ path })),
      }) };
    }
    assert.ok(args.includes("--registry=" + registry));
    if (args[0] === "view") {
      assert.equal(args[1], SPEC);
      if (published && afterPublish) return afterPublish(integrity);
      const value = published || existing === "same" ? integrity : existing;
      return value ? { status: 0, stdout: JSON.stringify(value) } : missing(SPEC);
    }
    assert.equal(args[0], "publish");
    assert.equal(args[1], archive);
    assert.ok(existsSync(archive));
    assert.equal(join(cwd, "github-delivery-" + version + ".tgz"), archive);
    assert.ok(args.includes("--ignore-scripts"));
    assert.deepEqual(args.slice(2, 4), ["--access", "public"]);
    published = !args.includes("--dry-run");
    return { status: 0, stdout: "" };
  }
  const env = {
    GITHUB_ACTIONS: "true", GITHUB_REF: "refs/tags/v" + version + "-npm.1",
    ACTIONS_ID_TOKEN_REQUEST_URL: "https://example.invalid", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "test",
  };
  return {
    calls, env, run: (dryRun = false) => publishNpmIdempotent({ npmCli: "pnpm", cwd: root, spawn, env, dryRun, sleep }),
    cleaned: () => !existsSync(archive), published: () => published,
  };
}

test("publishes the one verified archive and checks its registry integrity", t => {
  const fixture = publisherFixture(t);
  assert.equal(fixture.run().registryVerification, "verified");
  assert.deepEqual(fixture.calls, ["pack", "view", "view", "publish", "view"]);
  assert.ok(fixture.published());
  assert.ok(fixture.cleaned());
});

test("one upload survives a stale package index and a visible version without its checksum", t => {
  let elapsed = 0;
  const fixture = publisherFixture(t, {
    sleep: milliseconds => { elapsed += milliseconds; },
    afterPublish: integrity => {
      if (elapsed < 80_000) return missing(SPEC);
      if (elapsed < 110_000) return { status: 0, stdout: "" };
      return { status: 0, stdout: JSON.stringify(integrity) };
    },
  });
  assert.equal(fixture.run().registryVerification, "verified");
  assert.ok(elapsed >= 110_000 && elapsed <= 140_000);
  assert.equal(fixture.calls.filter(call => call === "publish").length, 1);
  assert.ok(fixture.cleaned());
});

test("a late mismatch or an unverified upload fails without republishing", t => {
  for (const result of ["sha512-different", ""]) {
    let elapsed = 0;
    const fixture = publisherFixture(t, {
      sleep: milliseconds => { elapsed += milliseconds; },
      afterPublish: () => elapsed < 80_000 ? missing(SPEC) : { status: 0, stdout: result },
    });
    assert.throws(() => fixture.run(), result ? /observed sha512-different/ : /observed missing/);
    assert.equal(elapsed, result ? 90_000 : 600_000);
    assert.equal(fixture.calls.filter(call => call === "publish").length, 1);
    assert.ok(fixture.cleaned());
  }
});

test("dry run tests the archive without a live write, OIDC or a registry comparison", t => {
  const fixture = publisherFixture(t, { existing: "sha512-other-platform" });
  delete fixture.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  assert.equal(fixture.run(true).status, "dry_run");
  assert.deepEqual(fixture.calls, ["pack", "publish"]);
  assert.ok(!fixture.published());
  assert.ok(fixture.cleaned());
  assert.throws(() => fixture.run(), /npm_publish_context_invalid/);
});

test("reuses identical versions and never overwrites a different registry archive", t => {
  const same = publisherFixture(t, { existing: "same" });
  same.env.GITHUB_REF = "refs/tags/v0.8.0";
  assert.equal(same.run().status, "already_published");
  assert.deepEqual(same.calls, ["pack", "view"]);
  const other = publisherFixture(t, { existing: "sha512-YWJjZA==" });
  assert.throws(() => other.run(), /npm_existing_version_integrity_mismatch/);
  assert.deepEqual(other.calls, ["pack", "view"]);
  assert.ok(other.cleaned());
});

test("rejects altered bytes, unexpected package contents and a mismatched release tag", t => {
  for (const options of [{ tamper: true }, { files: ["unexpected"] }]) {
    const fixture = publisherFixture(t, options);
    assert.throws(() => fixture.run(), /npm_pack_/);
    assert.deepEqual(fixture.calls, ["pack"]);
    assert.ok(fixture.cleaned());
  }
  const fixture = publisherFixture(t);
  fixture.env.GITHUB_REF = "refs/tags/v1.2.3";
  assert.throws(() => fixture.run(), /npm_publish_context_invalid/);
  assert.deepEqual(fixture.calls, []);
});
