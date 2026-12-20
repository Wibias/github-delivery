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

  assert.match(publishJob, /startsWith\(github\.ref, 'refs\/tags\/v'\)/);
  assert.match(publishJob, /github\.event_name == 'push' \|\| \(github\.event_name == 'workflow_dispatch' && inputs\.publish_npm\)/);
  assert.match(publishJob, /needs:\n      - validate\n      - publish/);
  assert.match(publishJob, /!cancelled\(\) && needs\.validate\.result == 'success'/);
  assert.match(publishJob, /needs\.publish\.result == 'success' && !endsWith\(github\.ref, '-npm\.1'\)/);
  assert.match(publishJob, /environment: release/);
  assert.match(publishJob, /id-token: write/);
  assert.doesNotMatch(publishJob, /contents: write|attestations: write/);
  assert.doesNotMatch(beforePublishJob, /publish-npm-idempotent|npm publish|npm-cli\.js publish/);
  assert.equal(
    (workflow.match(/node \.\.\/scripts\/publish-npm-idempotent\.mjs/g) || []).length,
    1,
    "npm publication entrypoint must occur exactly once",
  );
  assert.match(
    publisher,
    /\["publish", archive, "--access", "public", "--ignore-scripts"/,
  );
});

test("npm trusted publishing uses a fixed registry and no publish token secret", () => {
  const publishJob = npmPublishJobSource();

  assert.match(
    publishJob,
    /npm audit signatures --registry=https:\/\/registry\.npmjs\.org/,
  );
  assert.match(
    publishJob,
    /npm ci --prefix \.github\/npm-publish --include=dev --include=optional --ignore-scripts --registry=https:\/\/registry\.npmjs\.org/,
  );
  assert.match(
    publishJob,
    /npm run package:check[\s\S]*node \.\.\/scripts\/publish-npm-idempotent\.mjs --publish/,
  );
  assert.doesNotMatch(workflow, /NPM_TOKEN/);
  assert.doesNotMatch(workflow, /NODE_AUTH_TOKEN/);
  assert.match(publisher, /const registry = "https:\/\/registry\.npmjs\.org\/"/);
  assert.match(publisher, /ACTIONS_ID_TOKEN_REQUEST_URL/);
  assert.doesNotMatch(publisher, /--no-provenance|--provenance=false/);
});

test("npm publication remains fail-visible and resumable after GitHub publication", () => {
  const publishJob = npmPublishJobSource();

  assert.match(githubPublishJobSource(), /Rebuild from the tagged commit[\s\S]*Publish or verify GitHub Release/);
  assert.match(publishJob, /npm run package:check[\s\S]*Install pinned publisher[\s\S]*Publish or verify npm package/);
  assert.doesNotMatch(publishJob, /continue-on-error|\|\| true/);
  const existingCheck = publisher.indexOf("const existingIntegrity = publishedPackageIntegrity");
  const existingVersionCheck = publisher.indexOf("const existingVersion = publishedPackageVersion");
  const publishCall = publisher.indexOf('run(npmCli, args, { cwd: directory, spawn });');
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
  const audit = /npm audit --prefix \.github\/npm-publish --package-lock-only --include=dev --include=optional --audit-level=moderate --registry=https:\/\/registry\.npmjs\.org/;
  assert.ok(tagWorkflow.search(audit) >= 0);
  assert.ok(tagWorkflow.search(audit) < tagWorkflow.indexOf("- name: Create release tag"));
  const npm = npmPublishJobSource();
  assert.ok(npm.search(audit) >= 0);
  assert.ok(npm.search(audit) < npm.indexOf("- name: Install pinned publisher"));
  assert.match(npm, /Install pinned publisher[\s\S]*node scripts\/verify-npm-publish-tree\.mjs[\s\S]*Publish or verify npm package/);
});

test("recovery requires the protected helper and the exact verified original checkout", () => {
  assert.match(tagWorkflow, /npm_recovery:[\s\S]*type: boolean\n        default: false/);
  assert.match(tagWorkflow, /NPM_RECOVERY: \$\{\{ inputs\.npm_recovery \}\}/);
  assert.match(tagWorkflow, /if \[ "\$PUBLISH_NPM" != "true" \]; then exit 1; fi/);
  assert.match(tagWorkflow, /tag="\$\{tag\}-npm\.1"/);
  assert.match(tagWorkflow, /if: inputs\.npm_recovery[\s\S]*resolve-npm-recovery\.mjs[\s\S]*Reverify release target before tagging/);
  const validate = workflow.slice(0, workflow.indexOf("\n  authority_host:"));
  assert.match(validate, /npm_source: \$\{\{ steps\.recovery\.outputs\.source_commit \}\}/);
  assert.match(validate, /verify-release-source\.mjs[\s\S]*resolve-npm-recovery\.mjs[\s\S]*ref: \$\{\{ steps\.recovery\.outputs\.source_commit \}\}[\s\S]*Run repository checks/);
  assert.match(validate, /steps\.recovery\.outputs\.source_ref \|\| github\.ref/);
  assert.match(validate, /verify-existing-release\.mjs[\s\S]*gh attestation verify[\s\S]*--source-ref "\$RELEASE_REF" --source-digest "\$SOURCE_COMMIT"/);
  assert.match(workflow, /authority_host:\n    if: .*?!endsWith\(github\.ref, '-npm\.1'\)/);
  assert.match(githubPublishJobSource(), /if: .*?!endsWith\(github\.ref, '-npm\.1'\)/);
  const job = npmPublishJobSource();
  assert.match(job, /needs\.publish\.result == 'skipped' && endsWith\(github\.ref, '-npm\.1'\) &&\s+github\.event_name == 'workflow_dispatch' && needs\.validate\.outputs\.npm_source != ''/);
  assert.match(job, /ref: \$\{\{ needs\.validate\.outputs\.npm_source \|\| github\.sha \}\}\s+path: npm-source\s+persist-credentials: false/);
  assert.match(job, /working-directory: npm-source\s+run: npm run package:check/);
  assert.match(job, /working-directory: npm-source\s+run: node \.\.\/scripts\/publish-npm-idempotent\.mjs --publish/);
  assert.doesNotMatch(job, /gh release create|contents: write/);
});

test("the unprivileged Linux smoke check and protected job enforce the same toolchain gates", () => {
  const smoke = readFileSync(new URL("../../.github/workflows/npm-publisher.yml", import.meta.url), "utf8");
  assert.doesNotMatch(smoke, /: write|environment: release|--publish\b|secrets\./);
  assert.match(smoke, /node scripts\/publish-npm-idempotent\.mjs --dry-run/);
  for (const source of [smoke, npmPublishJobSource()]) {
    const gates = ["npm audit --prefix", "npm ci --prefix", "npm audit signatures", "node scripts/verify-npm-publish-tree.mjs", "publish-npm-idempotent.mjs"];
    let previous = -1;
    for (const gate of gates) {
      const current = source.indexOf(gate, source.indexOf("steps:"));
      assert.ok(current > previous, gate);
      previous = current;
    }
  }
});
