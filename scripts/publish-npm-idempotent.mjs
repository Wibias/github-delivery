#!/usr/bin/env node
import { boundedSpawnSync } from "./lib/subprocess-policy.mjs";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_PUBLISH_VERIFY_DELAYS_MS = Object.freeze([
  1_000,
  2_000,
  4_000,
  8_000,
  15_000,
  30_000,
]);

const SLEEP_SIGNAL = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(milliseconds) {
  Atomics.wait(SLEEP_SIGNAL, 0, 0, milliseconds);
}

function run(npmCli, args, { allowNotFound = false } = {}) {
  const result = boundedSpawnSync(process.execPath, [npmCli, ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
  });
  if (result.status === 0) return String(result.stdout || "").trim();
  const detail = String(result.stderr || result.stdout || "").trim();
  if (allowNotFound && /\bE404\b|\b404\b|not found/i.test(detail)) return null;
  throw new Error(detail || `npm_command_failed:${result.status}`);
}

function parseIntegrity(output, code) {
  if (!output) return null;
  try {
    const value = JSON.parse(output);
    if (typeof value === "string" && value) return value;
    if (Array.isArray(value) && value.length === 1) {
      const integrity = typeof value[0] === "string" ? value[0] : value[0]?.integrity;
      if (typeof integrity === "string" && integrity) return integrity;
    }
  } catch {
    if (/^sha\d+-/.test(output)) return output;
  }
  throw new Error(code);
}

function publishVerificationError(spec, expectedIntegrity, observedIntegrity) {
  return new Error(
    `npm_publish_verification_failed:${spec}: expected ${expectedIntegrity}, observed ${observedIntegrity || "missing"}`,
  );
}

function parseVersion(output, code) {
  if (!output) return null;
  try {
    const value = JSON.parse(output);
    if (typeof value === "string" && value) return value;
    if (Array.isArray(value) && value.length === 1 && typeof value[0] === "string" && value[0]) {
      return value[0];
    }
  } catch {
    if (/^\d+\.\d+\.\d+$/.test(output)) return output;
  }
  throw new Error(code);
}

export function parsePackIntegrity(output) {
  const code = "npm_pack_integrity_missing";
  let value;
  try {
    value = JSON.parse(output);
  } catch {
    throw new Error(code);
  }
  let entry;
  if (Array.isArray(value) && value.length === 1) {
    [entry] = value;
  } else if (value && typeof value === "object" && !Array.isArray(value)) {
    const rows = Object.entries(value);
    if (rows.length === 1 && rows[0][0] === rows[0][1]?.name) entry = rows[0][1];
  }
  if (typeof entry?.integrity !== "string" || !/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(entry.integrity)) {
    throw new Error(code);
  }
  return entry.integrity;
}

export function localPackageIntegrity(npmCli) {
  const directory = mkdtempSync(join(tmpdir(), "github-delivery-npm-pack-"));
  try {
    const output = run(npmCli, [
      "pack",
      "--json",
      "--ignore-scripts",
      "--pack-destination",
      directory,
    ]);
    return parsePackIntegrity(output);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

export function publishedPackageIntegrity(npmCli, spec) {
  const output = run(
    npmCli,
    ["view", spec, "dist.integrity", "--json"],
    { allowNotFound: true },
  );
  return parseIntegrity(output, "npm_published_integrity_invalid");
}

export function publishedPackageVersion(npmCli, spec) {
  const output = run(
    npmCli,
    ["view", spec, "version", "--json"],
    { allowNotFound: true },
  );
  return parseVersion(output, "npm_published_version_invalid");
}

export function verifyPublishedPackageIntegrity({
  npmCli,
  spec,
  expectedIntegrity,
  delaysMs = DEFAULT_PUBLISH_VERIFY_DELAYS_MS,
  sleep = sleepSync,
  lookup = publishedPackageIntegrity,
  allowMissingAfterRetries = false,
}) {
  let observedIntegrity = lookup(npmCli, spec);
  if (observedIntegrity === expectedIntegrity) return observedIntegrity;
  if (observedIntegrity) {
    throw publishVerificationError(spec, expectedIntegrity, observedIntegrity);
  }

  for (const delayMs of delaysMs) {
    sleep(delayMs);
    observedIntegrity = lookup(npmCli, spec);
    if (observedIntegrity === expectedIntegrity) return observedIntegrity;
    if (observedIntegrity) {
      throw publishVerificationError(spec, expectedIntegrity, observedIntegrity);
    }
  }

  if (allowMissingAfterRetries) return null;
  throw publishVerificationError(spec, expectedIntegrity, null);
}

export function publishNpmIdempotent({ npmCli, packageJsonPath = "package.json" }) {
  const packageJson = JSON.parse(readFileSync(resolve(packageJsonPath), "utf8"));
  const name = String(packageJson.name || "").trim();
  const version = String(packageJson.version || "").trim();
  if (!name || !/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error("npm_package_identity_invalid");
  }
  const spec = `${name}@${version}`;
  const localIntegrity = localPackageIntegrity(npmCli);
  const existingIntegrity = publishedPackageIntegrity(npmCli, spec);
  if (existingIntegrity) {
    if (existingIntegrity !== localIntegrity) {
      throw new Error(
        `npm_existing_version_integrity_mismatch:${spec}: expected ${localIntegrity}, observed ${existingIntegrity}`,
      );
    }
    return { spec, status: "already_published", integrity: localIntegrity };
  }

  const existingVersion = publishedPackageVersion(npmCli, spec);
  if (existingVersion) {
    const verifiedIntegrity = verifyPublishedPackageIntegrity({
      npmCli,
      spec,
      expectedIntegrity: localIntegrity,
      allowMissingAfterRetries: true,
    });
    if (!verifiedIntegrity) {
      throw new Error(`npm_existing_version_integrity_missing:${spec}`);
    }
    return { spec, status: "already_published", integrity: localIntegrity };
  }

  run(npmCli, ["publish", "--access", "public", "--ignore-scripts"]);
  const publishedIntegrity = verifyPublishedPackageIntegrity({
    npmCli,
    spec,
    expectedIntegrity: localIntegrity,
    allowMissingAfterRetries: true,
  });
  return {
    spec,
    status: "published",
    integrity: localIntegrity,
    registryVerification: publishedIntegrity ? "verified" : "deferred",
  };
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : null;
const modulePath = resolve(fileURLToPath(import.meta.url));
if (invokedPath && invokedPath === modulePath) {
  const npmCli = process.argv[2];
  if (!npmCli) {
    console.error("Usage: node scripts/publish-npm-idempotent.mjs <npm-cli.js>");
    process.exit(2);
  }
  try {
    process.stdout.write(`${JSON.stringify(publishNpmIdempotent({ npmCli: resolve(npmCli) }), null, 2)}\n`);
  } catch (error) {
    console.error(String(error?.message || error));
    process.exit(2);
  }
}
