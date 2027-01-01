import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempFixture } from "../helpers/temp-fixture.mjs";
import { planRuntime, runtimeGate, readProjectPolicy, parsePolicy } from "../../scripts/lib/runtime-gate.mjs";
import { combineShipGateResults } from "../../scripts/lib/ship-gate-policy.mjs";
import { assertPreOpenPublicationEvidence } from "../../scripts/lib/delivery-workflow-controller.mjs";

const repository = "acme/widget";
const headSha = "a".repeat(40);
const policy = {
  version: 1, repository, surface: "web",
  quality: [{ id: "unit", kind: "npm", script: "test", blocking: true }],
  features: { room: ["join", "leave"], stream: ["observe"] },
  rules: [{ prefixes: ["src/room/"], features: ["room"], risk: "high" }],
  fallback: ["stream"], exemptPrefixes: ["docs/"],
};
const paths = [{ filename: "docs/old", previous_filename: "src/room/move.js" }];
const baseSha = "b".repeat(40);
const input = { repository, headSha, baseSha, files: paths, policies: [policy, policy] };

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
  assert.deepEqual(readProjectPolicy(base, dir), policy);
  const limit = JSON.stringify(policy).padStart(65536);
  for (const text of [limit, limit + "\n"]) {
    writeFileSync(file, text);
    git("add", "verification/factory.json");
    const revision = commit();
    if (text === limit) {
      assert.deepEqual(readProjectPolicy(revision, dir), parsePolicy(text));
    } else {
      assert.throws(() => parsePolicy(text), /policy_unreadable/);
      assert.throws(() => readProjectPolicy(revision, dir), /policy_unreadable/);
    }
  }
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
  const select = candidate => planRuntime({ ...input, policies: [candidate, null] });
  assert.deepEqual(select(policy).features, { room: ["join", "leave"] });
  for (const bad of [{}, { ...policy, repository: "another/repo" }]) {
    assert.throws(() => select(bad), /policy_identity_invalid/);
  }
  for (const bad of [{ ...policy, fallback: [] }, { ...policy, fallback: ["../x"] },
    { ...policy, rules: [{ prefixes: [""], risk: "low", features: [] }] }]) {
    assert.throws(() => select(bad), /policy_list_invalid/);
  }
});

test("policy discovery also recognizes non-opted-in SHA-256 repositories", () => {
  const cwd = tempFixture("gd-factory-sha256-");
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();
  git("init", "--quiet", "--object-format=sha256");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "plain");
  assert.equal(readProjectPolicy(git("rev-parse", "HEAD"), cwd), null);
});

function proof(changeDecision = () => {}, changeChecks = () => {}, { headSha, baseSha } = input) {
  const root = tempFixture("gd-factory-");
  const dir = join(root, headSha, "candidate", "room");
  mkdirSync(dir, { recursive: true });
  const result = "pass";
  const shared = { repository, head_sha: headSha, run_id: "r1", stage: "candidate", result };
  const checks = ["join", "leave"].map((id) => ({ id, action: id, observed: "counter changed", result }));
  changeChecks(checks);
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
  const criteria = checks.map(({ id }) => ({ feature: "room", id, action: id, expected: "counter changed" }));
  const brief = { repository, head_sha: headSha, stage: shared.stage, run_id: shared.run_id, objective: "Verify room",
    surface: "web", risk: "high", criteria };
  const intake = { repository, request: { repository, objective: brief.objective, author: "owner", implementer: "dev", criteria },
    policy, base: baseSha };
  mkdirSync(join(root, "intake"));
  writeFileSync(join(root, "intake", hash(intake) + ".json"), JSON.stringify(intake));
  const log = "output";
  const gates = ["structure", "launch", "doctor", "drive", "cleanup", "seal-room", "verify-room", "quality-unit"].map(id => {
    writeFileSync(join(folder, id + ".log"), log);
    return { id, exit: 0, blocking: true, result: "pass", log_sha256: createHash("sha256").update(log).digest("hex") };
  });
  const review = { ...shared, reviewer: "QA", brief_sha256: hash(brief),
    checks: checks.map((item) => ({ ...item, feature: "room" })) };
  changeDecision(review);
  writeFileSync(join(folder, "decision.json"), JSON.stringify(review));
  writeFileSync(join(folder, "qa-brief.json"), JSON.stringify(brief));
  Object.assign(shared, { gates, intake: hash(intake), base_sha: intake.base, risk: "high", proof_sha256: hash({ room: hash(receipt) }), phase: "verified", reviewer: "QA", brief_sha256: hash(brief), review_sha256: hash(review) });
  run(shared);
  write(receipt);
  writeFileSync(join(dir, "execution.json"), data);
  return { root, dir, write, receipt, run, shared, folder };
}

test("a sealed action that differs from the frozen criterion is not proof of that action", () => {
  const { root } = proof(undefined, checks => { checks[0].action = "open FAQ"; });
  assert.equal(runtimeGate({ ...input, root }).decision, "blocked");
});

test("an approval is bound to the reviewed base at both release boundaries", () => {
  const { root } = proof();
  const previous = process.env.GD_RUNTIME_EVIDENCE_ROOT;
  process.env.GD_RUNTIME_EVIDENCE_ROOT = root;
  try {
    for (const base of [baseSha, "d".repeat(40), undefined]) {
      const expected = base === baseSha ? "ready" : "blocked";
      assert.equal(runtimeGate({ ...input, baseSha: base, root }).decision, expected);
      const snapshot = { repo: repository, headOid: headSha, evidence: { changedFiles: paths,
        runtimePolicies: [policy, policy], captureBoundary: { baseOid: base } } };
      assert.equal(combineShipGateResults({ snapshot }).components.runtime.decision, expected);
    }
  } finally {
    if (previous === undefined) delete process.env.GD_RUNTIME_EVIDENCE_ROOT;
    else process.env.GD_RUNTIME_EVIDENCE_ROOT = previous;
  }
});

test("a new command cannot reuse a blocking check ID from the base", () => {
  const { root } = proof();
  const prior = { ...policy, quality: [{ ...policy.quality[0], script: "test:integration" }] };
  assert.equal(runtimeGate({ ...input, root, policies: [prior, policy] }).decision, "blocked");
});

test("resuming a draft requires the original, still-valid runtime approval", () => {
  const cwd = tempFixture("gd-factory-resume-");
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();
  const commit = (path) => {
    git("add", path);
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "change");
    return git("rev-parse", "HEAD");
  };
  git("init", "--quiet");
  mkdirSync(join(cwd, "verification"));
  mkdirSync(join(cwd, "src", "room"), { recursive: true });
  writeFileSync(join(cwd, "verification", "factory.json"), JSON.stringify(policy));
  const baseSha = commit("verification");
  writeFileSync(join(cwd, "src", "room", "join.js"), "export const guests = 2;");
  const blob = git("hash-object", "-w", "src/room/join.js");
  const assets = Array.from({ length: 1600 }, (_, i) =>
    `src/room/assets/stadium/night/stands/high-detail/season-2027/away/supporters/red/frame-${i}.webp`);
  execFileSync("git", ["update-index", "--index-info"], {
    cwd, windowsHide: true, input: assets.map(path => `100644 ${blob}\t${path}\n`).join(""),
  });
  const headSha = commit("src/room/join.js");
  const files = ["src/room/join.js", ...assets].map(path => ({ path }));
  assert.ok(git("diff", "--name-status", "-z", baseSha + "..." + headSha).length > 128 * 1024);
  const { root, run, shared, folder } = proof(undefined, undefined, { headSha, baseSha });
  const approved = runtimeGate({ ...input, root, baseSha, headSha, files });
  assert.equal(approved.decision, "ready", approved.blockers.join());
  const runtime = { version: 1, required: true, approvalDigest: approved.approvalDigest };
  const scope = { repo: repository, headSha, baseSha };
  const snapshot = { ...scope, workflow: "create-pr-from-local-work",
    preOpenGate: { ...scope, decision: "ready", runtime, fileCount: files.length, diffIdentity: "sha256:" + "d".repeat(64) } };
  const previous = process.env.GD_RUNTIME_EVIDENCE_ROOT;
  const project = process.cwd();
  try {
    process.env.GD_RUNTIME_EVIDENCE_ROOT = root;
    process.chdir(cwd);
    const resume = () => assertPreOpenPublicationEvidence(snapshot, { action: "push_code", newTip: headSha });
    assert.doesNotThrow(resume);
    run({ ...shared, phase: "stopped", result: "fail" });
    assert.throws(resume, /runtime_stale/);
    run(shared);
    writeFileSync(join(folder, "cleanup.log"), "changed");
    assert.throws(resume, /runtime_stale/);
  } finally {
    process.chdir(project);
    if (previous === undefined) delete process.env.GD_RUNTIME_EVIDENCE_ROOT;
    else process.env.GD_RUNTIME_EVIDENCE_ROOT = previous;
  }
});

test("a sealed malformed review cannot convert arrays into matching check identifiers", () => {
  for (const key of ["id", "feature"]) {
    const { root } = proof(review => { review.checks[0][key] = [review.checks[0][key]]; });
    const gate = runtimeGate({ ...input, root });
    assert.equal(gate.decision, "blocked");
    assert.ok(gate.blockers.includes("review_check_invalid"));
  }
});

test("only a matching completed run and intact action observations pass", () => {
  const { root, dir, write, receipt, run, shared } = proof();
  const gate = () => runtimeGate({ ...input, root });
  assert.equal(gate().decision, "ready", gate().blockers.join());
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

test("delivery rechecks the approved artifacts, intake and all required local gates", () => {
  const { root, shared, run, folder, receipt, write } = proof();
  assert.equal(runtimeGate({ ...input, root, intake: shared.intake, files: [] }).approvedRun, shared.run_id);
  assert.equal(runtimeGate({ ...input, root, intake: "2".repeat(64), files: [] }).decision, "blocked");
  const gate = () => runtimeGate({ ...input, root });
  for (const patch of [
    { proof_sha256: "1".repeat(64) }, { intake: "2".repeat(64) },
    { gates: [] }, { gates: shared.gates.slice(0, -1) },
    { gates: shared.gates.map(g => g.id === "doctor" ? { ...g, exit: 1 } : g) },
    { gates: [...shared.gates, shared.gates[0]] },
  ]) {
    run({ ...shared, ...patch });
    assert.equal(gate().decision, "blocked", Object.keys(patch)[0]);
  }
  run(shared);
  write({ ...receipt, extra: "unreviewed data" });
  assert.equal(gate().decision, "blocked");
  write(receipt);
  assert.equal(gate().decision, "ready", gate().blockers.join());
  writeFileSync(join(folder, "quality-unit.log"), "modified");
  assert.equal(gate().decision, "blocked");
  assert.equal(runtimeGate({ ...input, root, files: [{ status: "renamed", filename: "docs/a" }] }).decision, "blocked");
});

test("final gate does not waive runtime when local checks replace remote checks", () => {
  const ready = { complete: true, decision: "ready" };
  const snapshot = { repo: repository, headOid: headSha, evidence: { changedFiles: paths, runtimePolicies: [policy, null] } };
  const result = combineShipGateResults({ snapshot, baseHealth: ready, reviewThreads: ready, reviewPolicy: ready, wake: ready,
    requiredChecks: { ...ready, evidenceMode: "local", localEvidence: { valid: true } } });
  assert.equal(result.decision, "blocked");
  assert.ok(result.blockers.some((item) => item.startsWith("runtime:")));
});
