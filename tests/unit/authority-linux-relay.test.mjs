import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { AUTHORITY_PROTOCOL, encodeAuthorityFrame, decodeAuthorityFrame,
  callAuthorityHostSync, linuxAuthorityPathsAvailable } from "../../scripts/lib/authority-host-client.mjs";
import { relayAuthorityFrame } from "../../authority-host/windows/relay-stdio.mjs";

const request = (method, params) => encodeAuthorityFrame({ protocol: AUTHORITY_PROTOCOL, id: "fixture", method, params });

test("forced-command bridge preserves a single exact request and response", () => {
  const operations = [{ action: "push_code", repo: "owner/repo", mutationMode: "maintainer" }];
  const calls = [];
  const result = relayAuthorityFrame(request("authorizeBatch", { operations }), input => {
    calls.push(input);
    return { grants: [{ operation: 0, token: "gd1.fixture" }] };
  });
  assert.deepEqual(calls, [{ method: "authorizeBatch", params: { operations }, id: "fixture" }]);
  assert.equal(decodeAuthorityFrame(result).ok, true);
});

test("bridge status discloses only readiness and signing-key identity", () => {
  const key = { kid: "fixture", alg: "ES256", status: "active" };
  const result = relayAuthorityFrame(request("status", {}), () => ({ status: "ready", protocol: AUTHORITY_PROTOCOL,
    key: { ...key, privateMetadata: "not needed" }, allowedRepositories: ["other/private"], activeBranchLeases: 3, activePrSessions: 4 }));
  assert.deepEqual(decodeAuthorityFrame(result).result, { status: "ready", protocol: AUTHORITY_PROTOCOL, key });
});

test("bridge denies nonpublication methods, actions and mode before touching authority", () => {
  const never = () => assert.fail("authority called");
  for (const [method, params] of [
    ["showControlCenter", {}], ["arbitrarySign", {}],
    ["authorizeBatch", { operations: [{ action: "merge_pr", mutationMode: "maintainer" }] }],
    ["authorizeBatch", { operations: [{ action: "create_pr", mutationMode: "autonomous" }] }],
    ["redeemGrant", { grant: `gd1.${Buffer.from(JSON.stringify({ action: "merge_pr" })).toString("base64url")}.sig`, scopeSha256: "a".repeat(64) }],
  ]) assert.throws(() => relayAuthorityFrame(request(method, params), never), /authority_relay_/);
});

test("bridge forwards denial and redemption failure without retrying", () => {
  let count = 0;
  const grant = `gd1.${Buffer.from(JSON.stringify({ action: "create_pr", maxMutationMode: "maintainer" })).toString("base64url")}.sig`;
  const result = relayAuthorityFrame(request("redeemGrant", { grant, scopeSha256: "f".repeat(64) }), () => {
    count += 1;
    throw new Error("authority_host_error:grant_already_consumed");
  });
  assert.equal(count, 1);
  assert.deepEqual(decodeAuthorityFrame(result), { protocol: AUTHORITY_PROTOCOL, id: "fixture", ok: false, error: { code: "grant_already_consumed" } });
});

test("Linux rejects an arbitrary endpoint even when no provider is provisioned", { skip: process.platform !== "linux" }, () => {
  assert.throws(() => callAuthorityHostSync({ method: "status", pipeName: "host-override" }), /authority_linux_endpoint_override_forbidden/);
  if (!linuxAuthorityPathsAvailable()) assert.throws(() => callAuthorityHostSync({ method: "status" }), /authority_linux_provider_required/);
});

test("Linux relay protocol and kernel peer checks run without provisioning", { skip: process.platform !== "linux" }, () => {
  const result = spawnSync("python3", ["-B", "authority-host/linux/test_relay.py"], { encoding: "utf8", timeout: 10_000 });
  assert.equal(result.status, 0, result.stderr || String(result.error));
});
