// Consume committed, declarative project policy. Never run candidate scripts during delivery.
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { boundedSpawnSync } from "./subprocess-policy.mjs";
import { readRuntimeVerificationReceipt } from "../runtime-verification-receipt.mjs";

export const POLICY_PATH = "verification/factory.json";
const SHA = /^[0-9a-f]{40}$/i;
const ID = /^[a-z][a-z0-9-]{0,80}$/;
const RISKS = ["low", "standard", "high", "critical"];

function git(args, cwd) {
  const result = boundedSpawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 128 * 1024 });
  if (result.status !== 0 || result.error) throw new Error("runtime_git_unreadable");
  return result.stdout.trim();
}

export function evidenceRoot(cwd = process.cwd()) {
  return process.env.GD_RUNTIME_EVIDENCE_ROOT ||
    git(["rev-parse", "--path-format=absolute", "--git-path", "factory-evidence"], cwd);
}

export function readProjectPolicy(sha, cwd = process.cwd()) {
  if (typeof sha !== "string" || !SHA.test(sha)) throw new Error("policy_commit_required");
  const row = git(["ls-tree", sha, "--", POLICY_PATH], cwd);
  if (!row) return null;
  if (!/^100(644|755) blob /.test(row)) throw new Error("policy_file_invalid");
  return parsePolicy(git(["show", sha + ":" + POLICY_PATH], cwd));
}

export function parsePolicy(text) {
  if (typeof text !== "string" || text.length > 65536) throw new Error("policy_unreadable");
  const policy = JSON.parse(text);
  if (!policy || Array.isArray(policy) || typeof policy !== "object") throw new Error("policy_invalid");
  return policy;
}

function list(items, accepts, allowEmpty = false) {
  if (!Array.isArray(items) || (!allowEmpty && !items.length) || !items.every(accepts) ||
      new Set(items).size !== items.length) throw new Error("policy_list_invalid");
}

function validate(policy, repository) {
  if (policy.version !== 1 || typeof policy.repository !== "string" ||
      policy.repository.toLowerCase() !== repository.toLowerCase()) throw new Error("policy_identity_invalid");
  if (!["web", "cli", "api", "desktop", "tui", "mobile", "library"].includes(policy.surface)) {
    throw new Error("policy_surface_invalid");
  }
  const id = (value) => typeof value === "string" && ID.test(value);
  const known = (name) => id(name) && Object.hasOwn(policy.features, name);
  const path = (value) => typeof value === "string" && value.trim() && !value.startsWith("/") && !value.includes("..");
  for (const [name, checks] of Object.entries(policy.features)) {
    if (!id(name)) throw new Error("policy_feature_invalid");
    list(checks, id);
  }
  list(policy.fallback, known);
  list(policy.exemptPrefixes, path, true);
  if (!Array.isArray(policy.rules)) throw new Error("policy_rules_invalid");
  for (const rule of policy.rules) {
    list(rule.prefixes, path);
    list(rule.features, known);
    if (!RISKS.includes(rule.risk)) throw new Error("policy_risk_invalid");
  }
}

export function planRuntime({ repository, headSha, files, policies, changedCount }) {
  const plan = { repository, headSha, risk: "low", features: {}, surface: null };
  if (!Array.isArray(policies) || policies.length !== 2) throw new Error("policy_endpoints_missing");
  for (const policy of policies) {
    if (policy === null) continue;
    validate(policy, repository);
    if (typeof headSha !== "string" || !SHA.test(headSha) || !Array.isArray(files)) throw new Error("candidate_incomplete");
    if (changedCount !== undefined && files.length !== changedCount) throw new Error("changed_paths_incomplete");
    if (plan.surface && plan.surface !== policy.surface) throw new Error("surface_change_requires_review");
    plan.surface = policy.surface;
    function include(names, risk) {
      if (RISKS.indexOf(risk) > RISKS.indexOf(plan.risk)) plan.risk = risk;
      for (const name of names) {
        const previous = Object.hasOwn(plan.features, name) ? plan.features[name] : [];
        plan.features[name] = [...new Set([...previous, ...policy.features[name]])];
      }
    }
    for (const row of files) {
      const current = row.filename ?? row.path;
      const previous = row.previous_filename ?? row.previousPath;
      for (const file of previous ? [current, previous] : [current]) {
        if (typeof file !== "string" || !file) throw new Error("changed_path_missing");
        const matches = (prefix) => file.startsWith(prefix);
        const rules = policy.rules.filter((rule) => rule.prefixes.some(matches));
        for (const rule of rules) include(rule.features, rule.risk);
        if (file === POLICY_PATH) include(policy.fallback, "high");
        else if (!rules.length && !policy.exemptPrefixes.some(matches)) include(policy.fallback, "high");
      }
    }
  }
  return plan;
}

function evidence(file) {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error("run_file_invalid");
  return JSON.parse(readFileSync(file, "utf8"));
}

function readRun(dir, plan, stage) {
  const run = evidence(join(dir, "run.json"));
  if (run.head_sha !== plan.headSha || run.repository?.toLowerCase() !== plan.repository.toLowerCase() ||
      run.stage !== stage || run.phase !== "verified" || run.result !== "pass" ||
      typeof run.run_id !== "string" || !/^[a-zA-Z0-9-]{1,80}$/.test(run.run_id)) throw new Error("run_incomplete");
  const attempt = join(dir, "attempts", run.run_id);
  const brief = evidence(join(attempt, "qa-brief.json"));
  const review = evidence(join(attempt, "decision.json"));
  const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  if (run.brief_sha256 !== hash(brief) || run.review_sha256 !== hash(review) ||
      review.brief_sha256 !== run.brief_sha256 || review.result !== "pass" ||
      typeof review.reviewer !== "string" || !review.reviewer.trim() || review.reviewer !== run.reviewer ||
      brief.repository !== run.repository ||
      ["run_id", "stage", "head_sha"].some((key) => brief[key] !== run[key] || review[key] !== run[key])) {
    throw new Error("independent_review_invalid");
  }
  const expected = new Set(brief.criteria.map(({ feature, id }) => feature + "/" + id));
  if (expected.size !== brief.criteria.length || !expected.size) throw new Error("review_criteria_invalid");
  for (const [feature, ids] of Object.entries(plan.features)) {
    if (ids.some((id) => !expected.has(feature + "/" + id))) throw new Error("review_coverage_missing:" + feature);
  }
  for (const check of review.checks) {
    if (check.result !== "pass" || typeof check.observed !== "string" || !check.observed.trim() ||
        !expected.delete(check.feature + "/" + check.id)) throw new Error("review_check_invalid");
  }
  if (expected.size) throw new Error("review_check_missing");
  return run.run_id;
}

export function runtimeGate(input) {
  const blockers = [];
  let plan;
  try {
    plan = planRuntime(input);
    if (Object.keys(plan.features).length) {
      const stage = "candidate";
      const dir = join(input.root || evidenceRoot(), plan.headSha, stage);
      const runId = readRun(dir, plan, stage);
      for (const [feature, requiredChecks] of Object.entries(plan.features)) {
        try {
          const outcome = readRuntimeVerificationReceipt({
            ...plan, receiptPath: join(dir, feature, "receipt.json"),
            feature, requiredChecks, stage, runId, requireProof: true,
          });
          if (outcome.status !== "pass_current") blockers.push(feature + ":" + outcome.status);
        } catch (error) {
          blockers.push(feature + ":" + (error.code || error.message));
        }
      }
    }
  } catch (error) {
    blockers.push(error.code || error.message);
  }
  return {
    decision: blockers.length ? "blocked" : "ready", complete: true, blockers,
    required: !plan || Object.keys(plan.features).length > 0, plan,
  };
}
