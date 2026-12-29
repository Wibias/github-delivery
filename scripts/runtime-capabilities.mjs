#!/usr/bin/env node
import { boundedSpawnSync } from "./lib/subprocess-policy.mjs";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { buildRuntimeCapabilities } from "./lib/runtime-capabilities.mjs";
import { readActivationReceipt } from "./lib/watchdog-activation.mjs";
import { ownedHelperEffect } from "./lib/watchdog-evidence-registry.mjs";

const usage =
  "Usage: node scripts/runtime-capabilities.mjs [--repo OWNER/REPO] [--input FILE]";

function parseBoolean(value) {
  if (value === undefined) return false;
  return ["1", "true", "yes", "on"].includes(String(value).toLowerCase());
}

function watchdogDeclaration(value) {
  if (value === undefined || value === null || value === "") return undefined;
  const normalized = String(value).toLowerCase();
  return ["hooks", "stream", "none"].includes(normalized) ? normalized : "none";
}

function commandAvailable(command, args = ["--version"]) {
  const result = boundedSpawnSync(command, args, { encoding: "utf8" });
  return result.status === 0;
}

function ghJson(args) {
  const result = boundedSpawnSync("gh", args, {
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
  });
  if (result.status !== 0) return null;
  try {
    return JSON.parse(result.stdout || "null");
  } catch {
    return null;
  }
}

function validRepo(value) {
  return typeof value === "string" && /^[\w-]+\/[\w.-]+$/.test(value) &&
    ![".", ".."].includes(value.split("/")[1]);
}

function detectRepo(repo) {
  if (repo) return validRepo(repo) ? repo : null;
  const gitUrl = boundedSpawnSync(
    "git",
    ["remote", "get-url", "--all", "origin"],
    { encoding: "utf8" },
  );
  if (gitUrl.status !== 0) return null;
  const url = String(gitUrl.stdout || "").trim();
  if (/[\r\n]/.test(url)) return null;
  const match = /^(?:https:\/\/github\.com(?::443)?\/|ssh:\/\/git@github\.com(?::22)?\/|git@github\.com:)([\w-]+\/[\w.-]+)$/i.exec(url);
  const detected = match?.[1].replace(/\.git$/i, "");
  return validRepo(detected) ? detected : null;
}

function validActor(actor) {
  return typeof actor?.login === "string" &&
    /^[a-z0-9][a-z0-9_-]{0,127}(?:\[bot\])?$/i.test(actor.login);
}

function sameRepo(observed, expected) {
  return validRepo(observed) && validRepo(expected) &&
    observed.toLowerCase() === expected.toLowerCase();
}

function reviewThreadsReadable(repo) {
  const [owner, name] = repo.split("/");
  const query = "query($owner:String!,$name:String!){repository(owner:$owner,name:$name){nameWithOwner pullRequests(first:1){nodes{reviewThreads(first:1){totalCount}}}}}";
  const result = ghJson(["api", "graphql", "-f", `query=${query}`, "-F", `owner=${owner}`, "-F", `name=${name}`]);
  const repository = result?.data?.repository;
  const nodes = repository?.pullRequests?.nodes;
  return !result?.errors && sameRepo(repository?.nameWithOwner, repo) &&
    Array.isArray(nodes) && nodes.length > 0 &&
    nodes.every(node => Number.isSafeInteger(node?.reviewThreads?.totalCount) && node.reviewThreads.totalCount >= 0);
}

function liveInput(repo) {
  const gh = commandAvailable("gh");
  const actor = gh ? ghJson(["api", "user", "--method", "GET"]) : null;
  const ghAuthenticated = gh && validActor(actor);
  const resolvedRepo = ghAuthenticated ? detectRepo(repo) : repo || null;
  const repoData = resolvedRepo && ghAuthenticated
    ? ghJson(["api", `repos/${resolvedRepo}`, "--method", "GET"])
    : null;
  const repoReadableViaGh = sameRepo(repoData?.full_name, resolvedRepo);
  const headWritableViaGh = repoReadableViaGh &&
    repoData?.permissions?.push === true && repoData.archived === false && repoData.disabled === false;
  const rulesets = repoReadableViaGh
    ? ghJson(["api", `repos/${resolvedRepo}/rulesets?per_page=1`, "--method", "GET"])
    : null;
  // GraphQL-only review access is independent of REST draft publication capability.
  const reviewThreadsReadableViaGh = repoReadableViaGh && reviewThreadsReadable(resolvedRepo);
  const codexHome = resolve(process.env.CODEX_HOME || join(homedir(), ".codex"));
  return {
    host: process.env.SHIPPING_GITHUB_HOST || "unknown",
    os: process.platform,
    repo: resolvedRepo,
    activation: readActivationReceipt({ codexHome }),
    probes: {
      node: true,
      git: commandAvailable("git"),
      gh,
      ghAuthenticated,
      repoReadableViaGh,
      headWritableViaGh,
      rulesetsReadableViaGh: Array.isArray(rulesets) && rulesets.every(rule => Number.isSafeInteger(rule?.id) && rule.id > 0),
      reviewThreadsReadableViaGh,
    },
    declarations: {
      connectorRead: parseBoolean(process.env.SHIPPING_GITHUB_CONNECTOR_READ),
      connectorWrite: parseBoolean(process.env.SHIPPING_GITHUB_CONNECTOR_WRITE),
      brokeredConnectorWrite: parseBoolean(
        process.env.SHIPPING_GITHUB_BROKERED_CONNECTOR_WRITE,
      ),
      composio: parseBoolean(process.env.SHIPPING_GITHUB_COMPOSIO),
      bugbot: parseBoolean(process.env.SHIPPING_GITHUB_BUGBOT),
      subagents: parseBoolean(process.env.SHIPPING_GITHUB_SUBAGENTS),
      reviewTool: parseBoolean(process.env.SHIPPING_GITHUB_REVIEW_TOOL),
      progressWatchdog: watchdogDeclaration(
        process.env.SHIPPING_GITHUB_PROGRESS_WATCHDOG,
      ),
      rulesetsReadable: parseBoolean(
        process.env.SHIPPING_GITHUB_CONNECTOR_RULESETS,
      ),
      reviewThreadsReadable: parseBoolean(
        process.env.SHIPPING_GITHUB_CONNECTOR_REVIEW_THREADS,
      ),
    },
  };
}

function parseArgs(argv) {
  let repo = null;
  let input = null;
  for (let index = 0; index < argv.length; index++) {
    const value = argv[index];
    if (value === "--repo") {
      repo = argv[++index];
      if (!validRepo(repo)) throw new Error("--repo requires OWNER/REPO");
    } else if (value === "--input") {
      input = argv[++index];
      if (!input) throw new Error("--input requires a file path");
    } else {
      throw new Error(`Unknown option: ${value}\n${usage}`);
    }
  }
  return { repo, input };
}

try {
  const args = parseArgs(process.argv.slice(2));
  const input = args.input
    ? JSON.parse(readFileSync(args.input, "utf8"))
    : liveInput(args.repo);
  const output = buildRuntimeCapabilities({ ...input, repo: input.repo ?? args.repo });
  output.gdEffect = {
    ...ownedHelperEffect("runtime-capabilities.mjs"),
    key: `runtime-capabilities:${output.repo || "current"}`,
  };
  process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
  if (!output.readyForReadOnly) process.exitCode = 2;
} catch (error) {
  console.error(String(error?.message || error));
  process.exit(2);
}
