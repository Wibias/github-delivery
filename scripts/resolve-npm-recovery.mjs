#!/usr/bin/env node
import { appendFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { validateReleaseSourceComparison } from "./lib/release-contract.mjs";
import { boundedSpawnSync } from "./lib/subprocess-policy.mjs";

function readGitHub(path) {
  const result = boundedSpawnSync("gh", ["api", path], { encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
  if (result.status !== 0) throw new Error("npm_recovery_lookup_failed:" + path);
  return JSON.parse(result.stdout);
}

export function resolveNpmRecovery({ helper, version, repo, branch, read = readGitHub }) {
  const tag = "v" + version;
  if (!/^\d+\.\d+\.\d+$/.test(version) || version === "0.0.0" || helper !== tag + "-npm.1") {
    throw new Error("npm_recovery_tag_invalid");
  }
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !branch) throw new Error("npm_recovery_repository_invalid");
  const base = "repos/" + repo;
  const sourceRef = "refs/tags/" + tag;
  const ref = read(base + "/git/ref/tags/" + tag);
  const sourceCommit = ref.object?.sha;
  if (ref.ref !== sourceRef || ref.object?.type !== "commit" || !/^[a-f0-9]{40}$/.test(sourceCommit)) {
    throw new Error("npm_recovery_source_invalid");
  }
  const release = read(base + "/releases/latest");
  if (release.tag_name !== tag || release.draft !== false || release.prerelease !== false || !release.published_at) {
    throw new Error("npm_recovery_release_invalid");
  }
  validateReleaseSourceComparison({
    sourceCommit, branch,
    comparison: read(base + "/compare/" + sourceCommit + "..." + encodeURIComponent(branch)),
  });
  return { sourceCommit, sourceRef };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const { sourceCommit, sourceRef } = resolveNpmRecovery({
      helper: process.argv[2],
      version: JSON.parse(readFileSync("package.json", "utf8")).version,
      repo: process.env.GITHUB_REPOSITORY,
      branch: process.env.RELEASE_DEFAULT_BRANCH,
    });
    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(process.env.GITHUB_OUTPUT, "source_commit=" + sourceCommit + "\nsource_ref=" + sourceRef + "\n");
    }
    console.log(JSON.stringify({ sourceCommit, sourceRef }));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
