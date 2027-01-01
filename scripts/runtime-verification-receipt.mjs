#!/usr/bin/env node
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";

const SHA_RE = /^[0-9a-f]{40}$/i;
const RESULTS = new Set(["pass", "fail", "blocked"]);
const SURFACES = new Set(["cli", "tui", "web", "desktop", "api", "mobile", "library"]);

function requireText(value, code) {
  if (typeof value !== "string" || !value.trim()) throw new Error(code);
  return value.trim();
}

function validateReceipt(receipt) {
  if (!receipt || typeof receipt !== "object" || Array.isArray(receipt)) throw new Error("receipt_invalid");
  if (![1, 2].includes(receipt.schema_version)) throw new Error("receipt_schema_unsupported");
  requireText(receipt.run_id, "receipt_run_id_invalid");
  requireText(receipt.repository, "receipt_repository_invalid");
  requireText(receipt.feature, "receipt_feature_invalid");
  if (typeof receipt.head_sha !== "string" || !SHA_RE.test(receipt.head_sha)) throw new Error("receipt_head_sha_invalid");
  if (!SURFACES.has(receipt.surface)) throw new Error("receipt_surface_invalid");
  if (!RESULTS.has(receipt.result)) throw new Error("receipt_result_invalid");
  if (!RESULTS.has(receipt.cleanup)) throw new Error("receipt_cleanup_invalid");
  for (const field of ["checks", "artifacts", "side_effects", "started_resources"]) {
    if (!Array.isArray(receipt[field])) throw new Error(`receipt_${field}_invalid`);
  }

  if (receipt.result === "pass") {
    if (receipt.cleanup !== "pass") throw new Error("pass_requires_cleanup_pass");
    if (!receipt.checks.length) throw new Error("pass_requires_checks");
    if (receipt.checks.some((check) => check?.result !== "pass")) throw new Error("pass_requires_all_checks_pass");
    const ids = receipt.checks.map((check) => requireText(check.id, "check_id_invalid"));
    if (new Set(ids).size !== ids.length) throw new Error("duplicate_check");
  }
  if (receipt.result === "blocked") {
    requireText(receipt.blocked_reason, "blocked_requires_reason");
  }
}

function readEvidence(file) {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error("evidence_file_invalid");
  return readFileSync(file);
}

function verifyExecution(file, receipt) {
  const [artifact] = receipt.artifacts;
  if (receipt.artifacts.length !== 1 || artifact?.type !== "execution" || artifact.path !== "execution.json") {
    throw new Error("execution_artifact_required");
  }
  const bytes = readEvidence(join(dirname(file), artifact.path));
  if (createHash("sha256").update(bytes).digest("hex") !== artifact.sha256) throw new Error("execution_digest_mismatch");
  const execution = JSON.parse(bytes);
  for (const key of ["run_id", "repository", "head_sha", "feature", "surface", "result", "checks", "cleanup", "stage"]) {
    if (!isDeepStrictEqual(execution[key], receipt[key])) throw new Error("execution_mismatch:" + key);
  }
  requireText(execution.driver, "execution_driver_required");
  requireText(execution.stage, "execution_stage_required");
  for (const check of execution.checks) {
    requireText(check.action, "execution_action_required");
    requireText(check.observed, "execution_observation_required");
  }
}

export function readRuntimeVerificationReceipt({
  receiptPath, repository, headSha, feature, requiredChecks = [], requiredActions, requireProof = false, surface, stage, runId,
}) {
  const expectedRepository = requireText(repository, "repository_required");
  const expectedHead = requireText(headSha, "head_sha_required");
  if (!SHA_RE.test(expectedHead)) throw new Error("head_sha_invalid");
  const file = requireText(receiptPath, "receipt_path_required");

  let receipt;
  try {
    receipt = JSON.parse(readEvidence(file));
  } catch (error) {
    throw new Error(`receipt_read_failed:${error.message}`);
  }
  validateReceipt(receipt);

  if (receipt.repository.toLowerCase() !== expectedRepository.toLowerCase()) {
    throw new Error(`repository_mismatch:${receipt.repository}:${expectedRepository}`);
  }

  if (feature !== undefined && receipt.feature !== feature) throw new Error("feature_mismatch");
  if (surface !== undefined && receipt.surface !== surface) throw new Error("surface_mismatch");
  if (stage !== undefined && receipt.stage !== stage) throw new Error("stage_mismatch");
  if (runId !== undefined && receipt.run_id !== runId) throw new Error("run_id_mismatch");
  const current = receipt.head_sha.toLowerCase() === expectedHead.toLowerCase();
  if (!current) {
    return {
      status: "stale",
      current: false,
      repository: receipt.repository,
      receipt_head_sha: receipt.head_sha,
      expected_head_sha: expectedHead,
      receipt_result: receipt.result,
      feature: receipt.feature,
      run_id: receipt.run_id,
    };
  }

  if (receipt.result === "pass") {
    for (const id of requiredChecks) {
      const match = receipt.checks.find((check) => check.id === id);
      if (!match) throw new Error("required_check_missing:" + id);
      if (requiredActions && (!Object.hasOwn(requiredActions, id) || requiredActions[id] !== match.action)) {
        throw new Error("required_action_mismatch:" + id);
      }
    }
    if (requireProof && receipt.schema_version !== 2) throw new Error("execution_proof_required");
    if (receipt.schema_version === 2) verifyExecution(file, receipt);
  }
  return {
    status: receipt.result === "pass" ? "pass_current" : receipt.result,
    current: true,
    repository: receipt.repository,
    receipt_head_sha: receipt.head_sha,
    expected_head_sha: expectedHead,
    receipt_result: receipt.result,
    feature: receipt.feature,
    run_id: receipt.run_id,
    blocked_reason: receipt.result === "blocked" ? receipt.blocked_reason : null,
  };
}

export async function evaluateRuntimeVerificationReceipt(options) {
  return readRuntimeVerificationReceipt(options);
}

function parseArgs(argv) {
  const result = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--require-proof") {
      result.requireProof = true;
      continue;
    }
    if (!argv[index + 1] || argv[index + 1].startsWith("--")) throw new Error("value_required:" + token);
    if (token === "--receipt") result.receiptPath = argv[++index];
    else if (token === "--feature") result.feature = argv[++index];
    else if (token === "--check") (result.requiredChecks ??= []).push(argv[++index]);
    else if (token === "--stage") result.stage = argv[++index];
    else if (token === "--surface") result.surface = argv[++index];
    else if (token === "--run-id") result.runId = argv[++index];
    else if (token === "--repo") result.repository = argv[++index];
    else if (token === "--head") result.headSha = argv[++index];
    else throw new Error(`unknown_argument:${token}`);
  }
  return result;
}

async function main() {
  try {
    const result = await evaluateRuntimeVerificationReceipt(parseArgs(process.argv.slice(2)));
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (result.status !== "pass_current") process.exitCode = 1;
  } catch (error) {
    process.stderr.write(`${JSON.stringify({ status: "invalid", error: String(error?.message || error) })}\n`);
    process.exitCode = 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) await main();
