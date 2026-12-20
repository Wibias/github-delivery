#!/usr/bin/env node
import { boundedSpawnSync } from "./lib/subprocess-policy.mjs";
import { verifyPublishingTree } from "./verify-npm-publish-tree.mjs";
import { createHash } from "node:crypto";
import { lstatSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const registry = "https://registry.npmjs.org/";

export const DEFAULT_PUBLISH_VERIFY_DELAYS_MS = Object.freeze([
  1_000,
  2_000,
  4_000,
  8_000,
  15_000,
  ...Array(9).fill(30_000),
  ...Array(5).fill(60_000),
]);

const SLEEP_SIGNAL = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(milliseconds) {
  console.error(`npm registry integrity pending, checking again in ${milliseconds / 1_000}s`);
  Atomics.wait(SLEEP_SIGNAL, 0, 0, milliseconds);
}

function run(npmCli, args, { cwd, spawn = boundedSpawnSync } = {}) {
  const result = spawn(npmCli, args, { cwd, encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
  const output = String(result.stdout || "").trim();
  if (result.status === 0) return output;
  if (args[0] === "view" && result.status === 1) {
    let error;
    try {
      error = JSON.parse(output).error;
    } catch {
      throw new Error("npm_command_failed:view");
    }
    if (error?.code === "ERR_PNPM_PACKAGE_NOT_FOUND" &&
        error.message === "No matching version found for " + args[1]) return null;
  }
  throw new Error("npm_command_failed:" + args[0] + ":" + result.status + " " +
    String(result.stderr || output).trim().slice(0, 1000));
}

function parseIntegrity(output, code) {
  if (output === null) return null;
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
  if (output === null) return null;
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

function parsePack(output) {
  const code = "npm_pack_integrity_missing";
  let value;
  try {
    value = JSON.parse(output);
  } catch {
    throw new Error(code);
  }
  let entry;
  if (typeof value?.name === "string" && value.name) {
    entry = value;
  } else if (Array.isArray(value) && value.length === 1) {
    [entry] = value;
  } else if (value && typeof value === "object" && !Array.isArray(value)) {
    const rows = Object.entries(value);
    if (rows.length === 1 && rows[0][0] === rows[0][1]?.name) entry = rows[0][1];
  }
  if (typeof entry?.integrity !== "string" || !/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(entry.integrity)) {
    throw new Error(code);
  }
  return entry;
}

export function parsePackIntegrity(output) {
  return parsePack(output).integrity;
}

function packArchive(npmCli, pkg, cwd, directory, spawn) {
  const output = run(npmCli, [
    "pack", "--json", "--ignore-scripts", "--pack-destination", directory,
  ], { cwd, spawn });
  const packed = parsePack(output);
  const { integrity } = packed;
  const archive = join(directory, pkg.name + "-" + pkg.version + ".tgz");
  const expected = [...pkg.files, "README.md", "LICENSE", "package.json"].sort();
  if (packed.name !== pkg.name || packed.version !== pkg.version || packed.filename !== archive ||
      !Array.isArray(packed.files) || !isDeepStrictEqual(packed.files.map(file => file.path).sort(), expected) ||
      !lstatSync(archive, { throwIfNoEntry: false })?.isFile()) {
    throw new Error("npm_pack_contents_invalid");
  }
  const digest = createHash("sha512").update(readFileSync(archive)).digest("base64");
  if (integrity !== "sha512-" + digest) throw new Error("npm_pack_integrity_mismatch");
  return { archive, integrity };
}

export function publishedPackageIntegrity(npmCli, spec, spawn, { allowPending = false } = {}) {
  const output = run(npmCli, ["view", spec, "dist.integrity", "--json", "--registry=" + registry], { spawn });
  // pnpm can return success with an empty field. This must never authorize an upload.
  if (allowPending && output === "") return null;
  return parseIntegrity(output, "npm_published_integrity_invalid");
}

export function publishedPackageVersion(npmCli, spec, spawn) {
  const output = run(npmCli, ["view", spec, "version", "--json", "--registry=" + registry], { spawn });
  return parseVersion(output, "npm_published_version_invalid");
}

export function verifyPublishedPackageIntegrity({
  npmCli,
  spec,
  expectedIntegrity,
  delaysMs = DEFAULT_PUBLISH_VERIFY_DELAYS_MS,
  sleep = sleepSync,
  spawn,
  lookup = publishedPackageIntegrity,
  allowMissingAfterRetries = false,
}) {
  for (const delayMs of [0, ...delaysMs]) {
    if (delayMs) sleep(delayMs);
    const observedIntegrity = lookup(npmCli, spec, spawn, { allowPending: true });
    if (observedIntegrity === expectedIntegrity) return observedIntegrity;
    if (observedIntegrity) {
      throw publishVerificationError(spec, expectedIntegrity, observedIntegrity);
    }
  }

  if (allowMissingAfterRetries) return null;
  throw publishVerificationError(spec, expectedIntegrity, null);
}

export function publishNpmIdempotent({
  npmCli, cwd = process.cwd(), spawn = boundedSpawnSync, env = process.env, dryRun = false, sleep,
}) {
  const pkg = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
  const { name, version } = pkg;
  if (name !== "github-delivery" || !/^\d+\.\d+\.\d+$/.test(version) ||
      pkg.publishConfig?.access !== "public" || pkg.publishConfig.registry !== registry) {
    throw new Error("npm_package_identity_invalid");
  }
  const tag = "refs/tags/v" + version;
  if (!dryRun && (env.GITHUB_ACTIONS !== "true" || ![tag, tag + "-npm.1"].includes(env.GITHUB_REF) ||
      !env.ACTIONS_ID_TOKEN_REQUEST_URL || !env.ACTIONS_ID_TOKEN_REQUEST_TOKEN)) {
    throw new Error("npm_publish_context_invalid");
  }
  const spec = name + "@" + version;
  const directory = mkdtempSync(join(tmpdir(), "github-delivery-npm-pack-"));
  try {
    const { archive, integrity } = packArchive(npmCli, pkg, cwd, directory, spawn);
    const args = ["publish", archive, "--access", "public", "--ignore-scripts", "--registry=" + registry];
    if (dryRun) {
      run(npmCli, [...args, "--dry-run"], { cwd: directory, spawn });
      return { spec, status: "dry_run", integrity };
    }

    const verification = { npmCli, spec, expectedIntegrity: integrity, spawn, sleep };
    const existingIntegrity = publishedPackageIntegrity(npmCli, spec, spawn);
    if (existingIntegrity) {
      if (existingIntegrity !== integrity) throw new Error("npm_existing_version_integrity_mismatch:" + spec);
      return { spec, status: "already_published", integrity };
    }

    const existingVersion = publishedPackageVersion(npmCli, spec, spawn);
    if (existingVersion) {
      if (existingVersion !== version || !verifyPublishedPackageIntegrity({
        ...verification, allowMissingAfterRetries: true,
      })) throw new Error("npm_existing_version_integrity_missing:" + spec);
      return { spec, status: "already_published", integrity };
    }

    run(npmCli, args, { cwd: directory, spawn });
    verifyPublishedPackageIntegrity(verification);
    return { spec, status: "published", integrity, registryVerification: "verified" };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : null;
const modulePath = resolve(fileURLToPath(import.meta.url));
if (invokedPath && invokedPath === modulePath) {
  const mode = process.argv[2];
  if (process.argv.length !== 3 || !["--dry-run", "--publish"].includes(mode)) {
    console.error("Usage: node scripts/publish-npm-idempotent.mjs --dry-run|--publish");
    process.exit(2);
  }
  try {
    const root = fileURLToPath(new URL("../.github/npm-publish/", import.meta.url));
    const { executable, version } = verifyPublishingTree(root);
    if (run(executable, ["--version"]) !== version) throw new Error("publishing_executable_version_mismatch");
    const result = publishNpmIdempotent({ npmCli: executable, dryRun: mode === "--dry-run" });
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(String(error?.message || error));
    process.exit(2);
  }
}
