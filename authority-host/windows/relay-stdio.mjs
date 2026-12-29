#!/usr/bin/env node
// A separately installed SSH forced command; the real Windows Hello/TPM host
// remains the only authority and retains its exact scope and redemption ledger.
import { AUTHORITY_PROTOCOL, MAX_AUTHORITY_FRAME_BYTES, decodeAuthorityFrame,
  encodeAuthorityFrame, callAuthorityHostSync } from "../../scripts/lib/authority-host-client.mjs";

import { pathToFileURL } from "node:url";

const methods = new Set(["status", "authorizeBatch", "redeemGrant"]);
const actions = new Set(["push_code", "create_pr"]);

function assertPublicationRequest(request) {
  const params = request.params;
  if (request.method === "status" && Object.keys(params).length !== 0) {
    throw new Error("authority_relay_params_invalid");
  }
  if (request.method === "authorizeBatch") {
    if (Object.keys(params).length !== 1 || !Array.isArray(params.operations) ||
        params.operations.length < 1 || params.operations.length > 20 ||
        params.operations.some(operation => !operation || !actions.has(operation.action) ||
          operation.mutationMode !== "maintainer")) {
      throw new Error("authority_relay_action_denied");
    }
  }
  if (request.method === "redeemGrant") {
    if (Object.keys(params).length !== 2 || typeof params.grant !== "string" ||
        !/^[0-9a-f]{64}$/i.test(String(params.scopeSha256 || ""))) {
      throw new Error("authority_relay_params_invalid");
    }
    const [prefix, payload, signature, extra] = params.grant.split(".");
    if (prefix !== "gd1" || !payload || !signature || extra !== undefined) throw new Error("authority_relay_grant_invalid");
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    // Payload is only used as a coarse allowlist. It is not trusted until
    // the existing authority host verifies signature/scope/expiry/redemption.
    if (!actions.has(claims?.action) || claims?.maxMutationMode !== "maintainer") {
      throw new Error("authority_relay_action_denied");
    }
  }
}
export function relayAuthorityFrame(frame, call = callAuthorityHostSync) {
  const request = decodeAuthorityFrame(frame);
  if (request.protocol !== AUTHORITY_PROTOCOL || typeof request.id !== "string" || !request.id ||
      !methods.has(request.method) || !request.params || typeof request.params !== "object" || Array.isArray(request.params)) {
    throw new Error("authority_relay_request_invalid");
  }
  assertPublicationRequest(request);
  let response;
  try {
    const hostResult = call({ method: request.method, params: request.params, id: request.id });
    // Do not export the operator's other allowed repositories or session counts.
    const result = request.method === "status" ? {
      status: hostResult?.status, protocol: hostResult?.protocol,
      key: hostResult?.key ? { kid: hostResult.key.kid, alg: hostResult.key.alg, status: hostResult.key.status } : null,
    } : hostResult;
    response = { protocol: AUTHORITY_PROTOCOL, id: request.id, ok: true, result };
  } catch (error) {
    const match = /^authority_host_error:([A-Za-z0-9_.-]+)$/.exec(String(error?.message || ""));
    response = { protocol: AUTHORITY_PROTOCOL, id: request.id, ok: false,
      error: { code: match?.[1] || "authority_relay_unavailable" } };
  }
  return encodeAuthorityFrame(response);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.platform !== "win32") throw new Error("authority_relay_windows_required");
    const chunks = [];
    let total = 0;
    for await (const chunk of process.stdin) {
      total += chunk.length;
      if (total > MAX_AUTHORITY_FRAME_BYTES + 4) throw new Error("authority_frame_too_large");
      chunks.push(chunk);
    }
    process.stdout.write(relayAuthorityFrame(Buffer.concat(chunks)));
  } catch {
    process.exitCode = 2;
  }
}
