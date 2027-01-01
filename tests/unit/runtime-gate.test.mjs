import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempFixture } from "../helpers/temp-fixture.mjs";
import { planRuntime, runtimeGate, readProjectPolicy, parsePolicy } from "../../scripts/lib/runtime-gate.mjs";
import { combineShipGateResults } from "../../scripts/lib/ship-gate-policy.mjs";

const repository = "acme/widget";
const headSha = "a".repeat(40);
const policy = {
  version: 1, repository, surface: "web",
  features: { room: ["join", "leave"], stream: ["observe"] },
  rules: [{ prefixes: ["src/room/"], features: ["room"], risk: "high" }],
  fallback: ["stream"], exemptPrefixes: ["docs/"],
};
const paths = [{ filename: "docs/old", previous_filename: "src/room/move.js" }];
const input = { repository, headSha, files: paths, policies: [policy, null] };

test("only committed base and head policy count, including candidate removal", () => {
  const cwd = tempFixture("gd-factory-policy-");
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();
  git("init", "--quiet");
  const dir = join(cwd, "verification");
  mkdirSync(dir);
  const file = join(dir, "factory.json");
  writeFileSync(file, JSON.stringify(policy));
  git("add", "verification/factory.json");
  const commit = () => {
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "policy");
    return git("rev-parse", "HEAD");
  };
  const base = commit();
  git("rm", "--cached", "verification/factory.json");
  const head = commit();
  writeFileSync(file, "null");
  const policies = [base, head].map((oid) => readProjectPolicy(oid, cwd));
  assert.deepEqual(policies, [policy, null]);
  assert.equal(runtimeGate({ ...input, policies, root: cwd }).decision, "blocked");
  assert.throws(() => readProjectPolicy("HEAD", cwd));
  assert.throws(() => parsePolicy("null"));
});

test("both endpoints and old names contribute, unknown paths get the fallback", () => {
  const change = { ...policy, rules: [], fallback: ["stream"], exemptPrefixes: [] };
  const plan = planRuntime({ ...input, policies: [policy, change] });
  assert.equal(plan.risk, "high");
  assert.deepEqual(plan.features, { room: ["join", "leave"], stream: ["observe"] });
  assert.deepEqual(planRuntime({ ...input, files: [{ path: "docs/only" }] }).features, {});
  assert.deepEqual(planRuntime({ ...input, files: [{ path: "new" }] }).features, { stream: ["observe"] });
  assert.equal(runtimeGate({ ...input, policies: [null, null] }).required, false);
  assert.equal(runtimeGate({ ...input, files: [{ path: "docs/a" }], changedCount: 2 }).decision, "blocked");
  for (const bad of [{}, { ...policy, fallback: [] }, { ...policy, repository: "another/repo" },
    { ...policy, fallback: ["../x"] }, { ...policy, rules: [{ prefixes: [""], risk: "low", features: [] }] }]) {
    assert.equal(runtimeGate({ ...input, policies: [bad, null] }).decision, "blocked");
  }
});

function proof() {
  const root = tempFixture("gd-factory-");
  const dir = join(root, headSha, "candidate", "room");
  mkdirSync(dir, { recursive: true });
  const result = "pass";
  const shared = { repository, head_sha: headSha, run_id: "r1", stage: "candidate", result };
  const checks = ["join", "leave"].map((id) => ({ id, action: id, observed: "counter changed", result }));
  const detail = { ...shared, checks, surface: "web", feature: "room", cleanup: result };
  const data = JSON.stringify({ ...detail, driver: "browser" });
  const sha256 = createHash("sha256").update(data).digest("hex");
  const receipt = { ...detail, schema_version: 2, artifacts: [{ type: "execution", path: "execution.json", sha256 }],
    side_effects: [], started_resources: [] };
  const write = (value) => writeFileSync(join(dir, "receipt.json"), JSON.stringify(value));
  const run = (value) => writeFileSync(join(dir, "..", "run.json"), JSON.stringify(value));
  const folder = join(dir, "..", "attempts", shared.run_id);
  mkdirSync(folder, { recursive: true });
  const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  const brief = { ...shared, criteria: checks.map(({ id }) => ({ id, feature: "room" })) };
  const review = { ...shared, reviewer: "QA", brief_sha256: hash(brief),
    checks: checks.map((item) => ({ ...item, feature: "room" })) };
  writeFileSync(join(folder, "decision.json"), JSON.stringify(review));
  writeFileSync(join(folder, "qa-brief.json"), JSON.stringify(brief));
  Object.assign(shared, { phase: "verified", reviewer: "QA", brief_sha256: hash(brief), review_sha256: hash(review) });
  run(shared);
  write(receipt);
  writeFileSync(join(dir, "execution.json"), data);
  return { root, dir, write, receipt, run, shared };
}

test("only a matching completed run and intact action observations pass", () => {
  const { root, dir, write, receipt, run, shared } = proof();
  const gate = () => runtimeGate({ ...input, root });
  assert.equal(gate().decision, "ready");
  for (const patch of [{ phase: "awaiting-review" }, { reviewer: "" }, { review_sha256: "" }, { brief_sha256: "wrong" }]) {
    run({ ...shared, ...patch });
    assert.equal(gate().decision, "blocked");
  }
  run(shared);
  for (const patch of [{ checks: receipt.checks.slice(1) }, { stage: "staging" }, { schema_version: 1 },
    { run_id: "old" }, { feature: "stream" }, { head_sha: "b".repeat(40) }, { surface: "cli" },
    { cleanup: "fail" }, { checks: receipt.checks.toReversed() }, { artifacts: [{ path: "../execution.json" }] }]) {
    write({ ...receipt, ...patch });
    assert.equal(gate().decision, "blocked");
  }
  write(receipt);
  run({ ...shared, result: "fail" });
  assert.equal(gate().decision, "blocked");
  run(shared);
  writeFileSync(join(dir, "execution.json"), "{}");
  assert.match(gate().blockers.join(), /digest_mismatch/);
});

test("final gate does not waive runtime when local checks replace remote checks", () => {
  const ready = { complete: true, decision: "ready" };
  const snapshot = { repo: repository, headOid: headSha, evidence: { changedFiles: paths, runtimePolicies: [policy, null] } };
  const result = combineShipGateResults({ snapshot, baseHealth: ready, reviewThreads: ready, reviewPolicy: ready, wake: ready,
    requiredChecks: { ...ready, evidenceMode: "local", localEvidence: { valid: true } } });
  assert.equal(result.decision, "blocked");
  assert.ok(result.blockers.some((item) => item.startsWith("runtime:")));
});
