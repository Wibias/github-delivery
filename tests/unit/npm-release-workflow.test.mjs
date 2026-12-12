import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const workflow = readFileSync(
  new URL("../../.github/workflows/release.yml", import.meta.url),
  "utf8",
).replace(/\r\n?/g, "\n");
const tagWorkflow = readFileSync(
  new URL("../../.github/workflows/create-release-tag.yml", import.meta.url),
  "utf8",
).replace(/\r\n?/g, "\n");
const publisher = readFileSync(
  new URL("../../scripts/publish-npm-idempotent.mjs", import.meta.url),
  "utf8",
).replace(/\r\n?/g, "\n");

function githubPublishJobSource() {
  const marker = "\n  publish:\n";
  const index = workflow.indexOf(marker);
  assert.notEqual(index, -1, "release workflow must contain a publish job");
  const npmIndex = workflow.indexOf("\n  publish_npm:\n");
  assert.ok(npmIndex > index, "release workflow must contain a separate npm job");
  return workflow.slice(index + 1, npmIndex);
}

function npmPublishJobSource() {
  const marker = "\n  publish_npm:\n";
  const index = workflow.indexOf(marker);
  assert.notEqual(index, -1, "release workflow must contain an npm publish job");
  return workflow.slice(index + 1);
}

test("npm trusted publishing runs only in its own protected tag job", () => {
  const publishJob = npmPublishJobSource();
  const beforePublishJob = workflow.slice(0, workflow.indexOf("\n  publish_npm:\n"));

  assert.match(
    publishJob,
    /if: startsWith\(github\.ref, 'refs\/tags\/v'\) && \(github\.event_name == 'push' \|\| \(github\.event_name == 'workflow_dispatch' && inputs\.publish_npm\)\)/,
  );
  assert.match(publishJob, /needs: publish/);
  assert.match(publishJob, /environment: release/);
  assert.match(publishJob, /id-token: write/);
  assert.doesNotMatch(publishJob, /contents: write|attestations: write/);
  assert.doesNotMatch(beforePublishJob, /publish-npm-idempotent|npm publish|npm-cli\.js publish/);
  assert.equal(
    (workflow.match(/node scripts\/publish-npm-idempotent\.mjs/g) || []).length,
    1,
    "npm publication entrypoint must occur exactly once",
  );
  assert.match(
    publisher,
    /run\(npmCli, \["publish", "--access", "public", "--ignore-scripts"\]\)/,
  );
});

test("npm trusted publishing uses registry setup and no publish token secret", () => {
  const publishJob = npmPublishJobSource();

  assert.match(
    publishJob,
    /- name: Set up Node\.js[\s\S]*?registry-url: https:\/\/registry\.npmjs\.org/,
  );
  assert.match(
    publishJob,
    /npm ci --prefix \.github\/npm-publish --include=dev --allow-remote=all --ignore-scripts/,
  );
  assert.match(
    publishJob,
    /npm run package:check[\s\S]*node scripts\/publish-npm-idempotent\.mjs/,
  );
  assert.doesNotMatch(workflow, /NPM_TOKEN/);
  assert.doesNotMatch(workflow, /NODE_AUTH_TOKEN/);
  assert.doesNotMatch(publisher, /--provenance/);
});

test("npm publication remains fail-visible and resumable after GitHub publication", () => {
  const publishJob = npmPublishJobSource();

  assert.match(githubPublishJobSource(), /Rebuild from the tagged commit[\s\S]*Publish or verify GitHub Release/);
  assert.match(publishJob, /npm run package:check[\s\S]*Install trusted-publishing npm CLI[\s\S]*Publish or verify npm package/);
  assert.doesNotMatch(publishJob, /continue-on-error|\|\| true/);
  const existingCheck = publisher.indexOf("const existingIntegrity = publishedPackageIntegrity");
  const existingVersionCheck = publisher.indexOf("const existingVersion = publishedPackageVersion");
  const publishCall = publisher.indexOf('run(npmCli, ["publish", "--access", "public", "--ignore-scripts"]);');
  assert.ok(existingCheck >= 0, "publisher must inspect existing package integrity");
  assert.ok(existingVersionCheck > existingCheck, "publisher must detect an existing version even when integrity is not yet visible");
  assert.ok(publishCall > existingVersionCheck, "publisher must verify/reuse before attempting publish");
  assert.match(publisher, /allowMissingAfterRetries:\s*true/);
  assert.match(publisher, /npm_existing_version_integrity_mismatch/);
  assert.match(publisher, /npm_existing_version_integrity_missing/);
  assert.match(publisher, /npm_publish_verification_failed/);
});

test("GitHub-only dispatch skips the npm toolchain, not release integrity checks", () => {
  for (const source of [workflow, tagWorkflow]) {
    assert.match(source, /workflow_dispatch:\n    inputs:\n      publish_npm:[\s\S]*?type: boolean\n        default: true/);
  }
  assert.match(tagWorkflow, /Audit locked publishing dependencies\n        if: inputs\.publish_npm/);
  assert.match(tagWorkflow, /PUBLISH_NPM: \$\{\{ inputs\.publish_npm \}\}/);
  assert.match(tagWorkflow, /--argjson publish_npm "\$\{PUBLISH_NPM\}"[\s\S]*inputs: \{publish_npm: \$publish_npm\}/);
  assert.match(tagWorkflow, /Run repository checks[\s\S]*Prepare and verify release[\s\S]*Reverify release target before tagging/);

  const githubPath = workflow.slice(0, workflow.indexOf("\n  publish_npm:\n"));
  assert.doesNotMatch(githubPath, /npm audit|npm ci|\.github\/npm-publish|registry-url/);
  assert.match(githubPublishJobSource(), /needs:\n      - validate\n      - authority_host/);
  assert.match(githubPublishJobSource(), /Attest release provenance[\s\S]*Attest Windows authority host[\s\S]*Attest release SBOM[\s\S]*Publish or verify GitHub Release/);
  assert.match(githubPublishJobSource(), /verify-existing-release\.mjs/);
});

test("requested npm publication fails closed before installing or running the publisher", () => {
  const audit = /npm audit --prefix \.github\/npm-publish --package-lock-only --include=dev --audit-level=moderate --registry=https:\/\/registry\.npmjs\.org/;
  assert.ok(tagWorkflow.search(audit) >= 0);
  assert.ok(tagWorkflow.search(audit) < tagWorkflow.indexOf("- name: Create release tag"));
  const npm = npmPublishJobSource();
  assert.ok(npm.search(audit) >= 0);
  assert.ok(npm.search(audit) < npm.indexOf("- name: Install trusted-publishing npm CLI"));
  assert.match(npm, /Install trusted-publishing npm CLI[\s\S]*node scripts\/verify-npm-publish-tree\.mjs[\s\S]*Publish or verify npm package/);
});

test("the npm publishing runner meets the supported Node 22 floor of the pinned CLI", () => {
  const lock = JSON.parse(readFileSync(new URL("../../.github/npm-publish/package-lock.json", import.meta.url), "utf8"));
  const npm = lock.packages["node_modules/npm"];
  const node22 = npm.engines.node.split(" || ").find((range) => range.startsWith("^22."));
  assert.ok(node22);
  assert.ok(npmPublishJobSource().includes("node-version: '" + node22 + "'"));
  assert.equal(lock.packages[""].devDependencies.npm, npm.version);
});
