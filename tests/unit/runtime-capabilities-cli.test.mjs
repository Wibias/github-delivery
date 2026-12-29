import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";

import { tempFixture } from "../helpers/temp-fixture.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const COMMAND = join(ROOT, "scripts", "runtime-capabilities.mjs");

function fixture(input) {
  const directory = tempFixture("github-delivery-capabilities-");
  const path = join(directory, "input.json");
  writeFileSync(path, JSON.stringify(input), "utf8");
  return path;
}

test("prints a deterministic offline brokered capability snapshot", () => {
  const path = fixture({
    host: "codex",
    os: "win32",
    repo: "acme/widgets",
    probes: {
      node: true,
      git: true,
      gh: false,
      ghAuthenticated: false,
    },
    declarations: {
      connectorRead: true,
      connectorWrite: true,
      brokeredConnectorWrite: true,
      subagents: true,
      reviewThreadsReadable: true,
      rulesetsReadable: true,
    },
  });
  const result = spawnSync(process.execPath, [COMMAND, "--input", path], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, PATH: "" },
  });
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.repo, "acme/widgets");
  assert.equal(output.fallbacks.githubReads, "connector");
  assert.equal(output.fallbacks.githubWrites, "connector-broker");
  assert.equal(output.readyForMutation, true);
});

test("does not report mutation readiness for an unbrokered connector", () => {
  const path = fixture({
    probes: { node: true, git: true, gh: false, ghAuthenticated: false },
    declarations: {
      connectorRead: true,
      connectorWrite: true,
      brokeredConnectorWrite: false,
      reviewThreadsReadable: true,
      rulesetsReadable: true,
    },
  });
  const result = spawnSync(process.execPath, [COMMAND, "--input", path], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, PATH: "" },
  });
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.readyForReadOnly, true);
  assert.equal(output.readyForMutation, false);
  assert.equal(output.fallbacks.githubWrites, "unavailable");
  assert.ok(output.degraded.includes("github_write_not_brokered"));
});

test("returns two when neither connector nor gh can read GitHub", () => {
  const path = fixture({
    probes: { node: true, git: true, gh: false, ghAuthenticated: false },
    declarations: {},
  });
  const result = spawnSync(process.execPath, [COMMAND, "--input", path], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, PATH: "" },
  });
  assert.equal(result.status, 2);
  assert.ok(JSON.parse(result.stdout).degraded.includes("github_read_unavailable"));
});

function liveFixture({ actor = { login: "agent" }, repository = { full_name: "acme/widgets", permissions: { push: true }, archived: false, disabled: false },
  origin = "https://github.com/acme/widgets.git", rulesets = [], graph = null,
  repo = "acme/widgets" } = {}) {
  const directory = tempFixture("github-delivery-proxy-capabilities-");
  const calls = join(directory, "calls");
  writeFileSync(join(directory, "gh"), `#!/bin/sh
printf '%s\n' "$*" >> "$CAP_CALLS"
case "$1 $2" in
  "--version ") exit 0 ;;
  "auth status"|"repo view") exit 1 ;;
  "api user") printf '%s\n' "$CAP_ACTOR" ;;
  "api repos/acme/widgets") printf '%s\n' "$CAP_REPO" ;;
  "api repos/acme/widgets/rulesets?per_page=1") printf '%s\n' "$CAP_RULESETS" ;;
  "api graphql") if [ -z "$CAP_GRAPH" ]; then exit 1; fi; printf '%s\n' "$CAP_GRAPH" ;;
  *) exit 1 ;;
esac
`, { mode: 0o700 });
  writeFileSync(join(directory, "git"), `#!/bin/sh
case "$1 $2" in
  "--version ") exit 0 ;;
  "remote get-url"|"config --get") printf '%s\n' "$CAP_ORIGIN" ;;
  *) exit 1 ;;
esac
`, { mode: 0o700 });
  const result = spawnSync(process.execPath, [COMMAND, ...(repo ? ["--repo", repo] : [])], {
    cwd: ROOT, encoding: "utf8", env: { PATH: directory, HOME: directory, CODEX_HOME: directory,
      CAP_CALLS: calls, CAP_ACTOR: JSON.stringify(actor), CAP_REPO: JSON.stringify(repository),
      CAP_ORIGIN: origin, CAP_RULESETS: JSON.stringify(rulesets), CAP_GRAPH: graph ? JSON.stringify(graph) : "" },
  });
  return { status: result.status, output: JSON.parse(result.stdout), calls: readFileSync(calls, "utf8") };
}

test("actual REST-proxy probe does not depend on local gh auth status or GraphQL repository lookup",
  { skip: process.platform === "win32" }, () => {
    const { status, output, calls } = liveFixture();
    assert.equal(status, 0);
    assert.equal(output.tools.ghAuthenticated, true);
    assert.equal(output.github.repoReadable, true);
    assert.equal(output.github.headWritable, true);
    assert.equal(output.github.brokerWriteAvailable, true);
    assert.equal(output.readyForMutation, true);
    assert.equal(output.github.reviewThreadsReadable, false);
    assert.equal(output.github.rulesetsReadable, true);
    assert.doesNotMatch(calls, /^(?:auth status|repo view)/m);
  });


test("actual REST-proxy probe fails closed for invalid actors, wrong repos and missing literal push permissions",
  { skip: process.platform === "win32" }, () => {
    for (const actor of [null, {}, { login: null }, { login: 1 }, { login: "not a login" }]) {
      const { status, output } = liveFixture({ actor });
      assert.equal(status, 2);
      assert.equal(output.tools.ghAuthenticated, false);
      assert.equal(output.readyForMutation, false);
    }
    for (const repository of [null, {}, { full_name: "other/widgets", permissions: { push: true }, archived: false, disabled: false }]) {
      const { status, output } = liveFixture({ repository });
      assert.equal(status, 2);
      assert.equal(output.github.repoReadable, false);
      assert.equal(output.readyForMutation, false);
    }
    for (const repository of [
      { full_name: "acme/widgets" }, { full_name: "acme/widgets", permissions: { push: false, admin: true }, archived: false, disabled: false },
      { full_name: "acme/widgets", permissions: { push: "true" }, archived: false, disabled: false },
      { full_name: "acme/widgets", permissions: { push: true }, archived: true, disabled: false },
      { full_name: "acme/widgets", permissions: { push: true }, archived: false, disabled: true },
      { full_name: "acme/widgets", permissions: { push: true } },
      ...[undefined, null, "false", 0, [], {}].flatMap(value => [
        { full_name: "acme/widgets", permissions: { push: true }, archived: value, disabled: false },
        { full_name: "acme/widgets", permissions: { push: true }, archived: false, disabled: value },
      ]),
    ]) {
      const { status, output } = liveFixture({ repository });
      assert.equal(status, 0);
      assert.equal(output.github.repoReadable, true);
      assert.equal(output.github.brokerWriteAvailable, false);
      assert.equal(output.readyForMutation, false);
    }
  });

test("repository discovery binds canonical origin and reports optional read capabilities independently",
  { skip: process.platform === "win32" }, () => {
    for (const origin of ["https://github.com/acme/widgets.git", "git@github.com:acme/widgets.git", "ssh://git@github.com/acme/widgets"]) {
      const { status, output } = liveFixture({ origin, repo: null, rulesets: null });
      assert.equal(status, 0);
      assert.equal(output.repo, "acme/widgets");
      assert.equal(output.readyForMutation, true);
      assert.equal(output.github.rulesetsReadable, false);
      assert.equal(output.github.reviewThreadsReadable, false);
    }
    for (const origin of ["https://github.com:8443/acme/widgets", "https://user@github.com/acme/widgets", "ext://github.com/acme/widgets", "https://github.com/acme/widgets\nhttps://github.com/acme/widgets"]) {
      const { status, output } = liveFixture({ origin, repo: null });
      assert.equal(status, 2);
      assert.equal(output.readyForMutation, false);
    }
    const graph = { data: { repository: { nameWithOwner: "acme/widgets", pullRequests: { nodes: [{ reviewThreads: { totalCount: 0 } }] } } } };
    const { output } = liveFixture({ graph, rulesets: [{ id: 1 }] });
    assert.equal(output.github.reviewThreadsReadable, true);
    assert.equal(output.github.rulesetsReadable, true);
    const wrongGraph = structuredClone(graph);
    wrongGraph.data.repository.nameWithOwner = "other/widgets";
    assert.equal(liveFixture({ graph: wrongGraph }).output.github.reviewThreadsReadable, false);
    const erroredGraph = { ...graph, errors: [{ message: "denied" }] };
    assert.equal(liveFixture({ graph: erroredGraph }).output.github.reviewThreadsReadable, false);
  });
