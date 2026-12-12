import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const workflowBrief = join(repoRoot, "scripts", "workflow-brief.mjs");
const controller = join(repoRoot, "scripts", "delivery-controller.mjs");
const HEAD = "a".repeat(40);
const NEXT_HEAD = "b".repeat(40);

function run(script, args, stateDir) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: repoRoot,
    env: { ...process.env, GITHUB_DELIVERY_STATE_DIR: stateDir },
    encoding: "utf8",
    shell: false,
  });
}

function bootstrap(stateDir, head = HEAD) {
  return run(
    workflowBrief,
    ["create-pr-from-local-work", "--repo", "Wibias/example", "--head", head],
    stateDir,
  );
}

test("local PR workflow brief creates and resumes one deterministic head-bound checkpoint", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "gd-local-pr-bootstrap-"));

  const first = bootstrap(stateDir);
  assert.equal(first.status, 0, first.stderr);
  const firstPacket = JSON.parse(first.stdout);
  assert.equal(firstPacket.workflow, "create-pr-from-local-work");
  assert.ok(firstPacket.documents.every((row) => row.sha256 && row.content === undefined));
  assert.equal(firstPacket.controller.snapshot.usage.workflowTokens, null);
  assert.ok(firstPacket.commands.length > 0);
  const full = run(workflowBrief, ["create-pr-from-local-work", "--repo", "Wibias/example", "--head", HEAD, "--full"], stateDir);
  assert.equal(full.status, 0, full.stderr);
  assert.ok(JSON.parse(full.stdout).documents.every((row) => row.content));
  assert.ok(first.stdout.length < full.stdout.length / 3);
  assert.equal(firstPacket.controller.reused, false);
  assert.equal(firstPacket.controller.snapshot.repo, "Wibias/example");
  assert.equal(firstPacket.controller.snapshot.headSha, HEAD);
  assert.equal(firstPacket.controller.snapshot.phase, "ROUTE");
  assert.match(firstPacket.controller.checkpointPath, /workflow-checkpoints[/\\][0-9a-f]{64}\.json$/i);

  const saved = JSON.parse(readFileSync(firstPacket.controller.checkpointPath, "utf8"));
  assert.equal(saved.headSha, HEAD);

  const advanced = run(
    controller,
    ["transition", firstPacket.controller.checkpointPath, "PREFLIGHT"],
    stateDir,
  );
  assert.equal(advanced.status, 0, advanced.stderr);

  const second = bootstrap(stateDir);
  assert.equal(second.status, 0, second.stderr);
  const secondPacket = JSON.parse(second.stdout);
  assert.equal(secondPacket.controller.reused, true);
  assert.equal(secondPacket.controller.checkpointPath, firstPacket.controller.checkpointPath);
  assert.equal(secondPacket.controller.snapshot.phase, "PREFLIGHT");

  const differentHead = bootstrap(stateDir, NEXT_HEAD);
  assert.equal(differentHead.status, 0, differentHead.stderr);
  const differentPacket = JSON.parse(differentHead.stdout);
  assert.equal(differentPacket.controller.reused, false);
  assert.notEqual(differentPacket.controller.checkpointPath, firstPacket.controller.checkpointPath);
  assert.equal(differentPacket.controller.snapshot.headSha, NEXT_HEAD);
});

test("local PR workflow brief fails closed without repository and routed-head identity", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "gd-local-pr-bootstrap-missing-"));
  const result = run(workflowBrief, ["create-pr-from-local-work"], stateDir);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /create-pr-from-local-work requires --repo and --head/);
});

test("Codex usage measures generated deltas without charging repeated cached input", () => {
  const directory = mkdtempSync(join(tmpdir(), "gd-usage-samples-"));
  const file = join(directory, "rollout.jsonl");
  const path = JSON.parse(bootstrap(directory).stdout).controller.checkpointPath;
  const observe = (turn) => run(controller, ["usage", path, "--compact", "--codex-rollout", file, "--turn", turn], directory);
  const row = (turn, output) => ({
    type: "token_usage_record", payload: {
      turn_id: turn,
      usage: { input_tokens: 219101 },
      turn_token_usage: { input_tokens: 23000000, cached_input_tokens: 22700000, output_tokens: output },
    },
  });
  writeFileSync(file, JSON.stringify(row("turn-1", 500)) + "\n");
  const unknown = JSON.parse(observe("absent").stdout).snapshot.usage;
  assert.equal(unknown.telemetry.status, "unavailable");
  assert.equal(unknown.workflowTokens, null);
  const first = observe("turn-1");
  assert.equal(first.status, 0, first.stderr);
  writeFileSync(file, [row("turn-1", 500), row("other-turn", 999999), row("turn-1", 13000)].map(JSON.stringify).join("\n"));
  const result = observe("turn-1");
  assert.equal(result.status, 3, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.result.reason, "phase_token_limit");
  assert.equal(payload.snapshot.usage.workflowTokens, 12500);
  assert.equal(payload.snapshot.usage.telemetry.lastRequestInputTokens, 219101);
  assert.equal(payload.snapshot.usage.telemetry.cumulativeCachedInputTokens, 22700000);
});
