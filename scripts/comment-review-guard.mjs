#!/usr/bin/env node
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

import { isDirectInvocation } from "./lib/direct-invocation.mjs";
import { writeNewJson } from "./lib/write-new-json.mjs";

const SNAPSHOT_SCHEMA_VERSION = 1;
const SNAPSHOT_KIND = "github-delivery/comment-review-snapshot";
const MAX_SCOPE_FILES = 200;
const MAX_SCOPE_BYTES = 32 * 1024 * 1024;
const MAX_SNAPSHOT_BYTES = 48 * 1024 * 1024;
const USAGE = `Usage:
  node scripts/comment-review-guard.mjs capture --root ROOT --files FILE --snapshot FILE
  node scripts/comment-review-guard.mjs verify --root ROOT --snapshot FILE
  node scripts/comment-review-guard.mjs restore --root ROOT --snapshot FILE
  node scripts/comment-review-guard.mjs discard --snapshot FILE`;

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function sortedUnique(values) {
  return [...new Set((values || []).map(String).filter(Boolean))].sort();
}

function escapesRoot(root, target) {
  const value = relative(root, target);
  return value === ".." || value.startsWith(`..${sep}`) || isAbsolute(value);
}

function canonicalRoot(root) {
  const resolved = resolve(String(root || ""));
  const stat = lstatSync(resolved);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error("comment_review_root_invalid");
  }
  return realpathSync(resolved);
}

function normalizedScopePath(root, value, { allowMissing = false } = {}) {
  const raw = String(value || "").trim();
  if (!raw || isAbsolute(raw)) throw new Error(`comment_review_scope_path_invalid:${raw || "(empty)"}`);
  const absolute = resolve(root, raw);
  const lexical = relative(root, absolute);
  if (!lexical || escapesRoot(root, absolute)) {
    throw new Error(`comment_review_scope_path_invalid:${raw}`);
  }

  if (!allowMissing || existsSync(absolute)) {
    const stat = lstatSync(absolute);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error(`comment_review_scope_file_invalid:${raw}`);
    }
    if (escapesRoot(root, realpathSync(absolute))) {
      throw new Error(`comment_review_scope_path_invalid:${raw}`);
    }
  } else if (escapesRoot(root, realpathSync(dirname(absolute)))) {
    throw new Error(`comment_review_scope_path_invalid:${raw}`);
  }

  return { path: lexical.replaceAll("\\", "/"), absolute };
}

function snapshotTargetOutsideRoot(root, snapshotPath) {
  const target = resolve(String(snapshotPath || ""));
  const parent = realpathSync(dirname(target));
  if (target === root || !escapesRoot(root, target) || parent === root || !escapesRoot(root, parent)) {
    throw new Error("comment_review_snapshot_must_be_outside_root");
  }
  return target;
}

function writePrivateSnapshot(root, path, value) {
  const target = snapshotTargetOutsideRoot(root, path);
  writeNewJson(target, value, { mode: 0o600 });
}

function validSnapshotEntry(entry) {
  return (
    entry &&
    typeof entry === "object" &&
    typeof entry.path === "string" &&
    /^[0-9a-f]{64}$/i.test(String(entry.sha256 || "")) &&
    typeof entry.contentBase64 === "string" &&
    Number.isInteger(entry.mode)
  );
}

function readSnapshot(snapshotPath) {
  const target = resolve(String(snapshotPath || ""));
  const stat = lstatSync(target);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_SNAPSHOT_BYTES) {
    throw new Error("comment_review_snapshot_invalid");
  }
  const parsed = JSON.parse(readFileSync(target, "utf8"));
  if (
    parsed?.schemaVersion !== SNAPSHOT_SCHEMA_VERSION ||
    parsed?.kind !== SNAPSHOT_KIND ||
    typeof parsed?.root !== "string" ||
    !Array.isArray(parsed?.files) ||
    parsed.files.length === 0 ||
    parsed.files.length > MAX_SCOPE_FILES ||
    !parsed.files.every(validSnapshotEntry)
  ) {
    throw new Error("comment_review_snapshot_invalid");
  }
  return parsed;
}

function assertSnapshotRoot(root, snapshot) {
  const canonical = canonicalRoot(root);
  if (canonical !== snapshot.root) throw new Error("comment_review_snapshot_root_mismatch");
  snapshotTargetOutsideRoot(canonical, snapshot.__path || "");
  return canonical;
}

function snapshotWithPath(snapshotPath) {
  const snapshot = readSnapshot(snapshotPath);
  Object.defineProperty(snapshot, "__path", {
    value: resolve(String(snapshotPath || "")),
    enumerable: false,
  });
  return snapshot;
}

function entryState(root, entry) {
  const scoped = normalizedScopePath(root, entry.path, { allowMissing: true });
  if (!existsSync(scoped.absolute)) return { ...scoped, changed: true, reason: "missing" };
  const bytes = readFileSync(scoped.absolute);
  if (sha256(bytes) !== entry.sha256 || bytes.toString("base64") !== entry.contentBase64) {
    return { ...scoped, changed: true, reason: "bytes_changed" };
  }
  return { ...scoped, changed: false, reason: null };
}

export function captureCommentReviewSnapshot({ root, files, snapshotPath, scopeDigest } = {}) {
  const canonical = canonicalRoot(root);
  const paths = sortedUnique(files);
  if (paths.length === 0) throw new Error("comment_review_scope_files_required");
  if (paths.length > MAX_SCOPE_FILES) throw new Error("comment_review_scope_too_many_files");
  let totalBytes = 0;
  const entries = paths.map((path) => {
    const scoped = normalizedScopePath(canonical, path);
    const stat = lstatSync(scoped.absolute);
    const bytes = readFileSync(scoped.absolute);
    totalBytes += bytes.length;
    if (totalBytes > MAX_SCOPE_BYTES) throw new Error("comment_review_scope_too_large");
    return {
      path: scoped.path,
      sha256: sha256(bytes),
      contentBase64: bytes.toString("base64"),
      mode: stat.mode & 0o777,
    };
  });
  writePrivateSnapshot(canonical, snapshotPath, {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    kind: SNAPSHOT_KIND,
    ...(scopeDigest ? { scopeDigest } : {}),
    root: canonical,
    files: entries,
  });
  return { fileCount: entries.length, totalBytes, files: entries.map((entry) => entry.path) };
}

export function verifyCommentReviewSnapshot({ root, snapshotPath, expectedFiles, scopeDigest } = {}) {
  const snapshot = snapshotWithPath(snapshotPath);
  const canonical = assertSnapshotRoot(root, snapshot);
  if (scopeDigest && snapshot.scopeDigest !== scopeDigest) {
    throw new Error("comment_review_snapshot_run_mismatch");
  }
  if (expectedFiles && JSON.stringify(sortedUnique(expectedFiles)) !==
      JSON.stringify(snapshot.files.map(entry => entry.path).sort())) {
    throw new Error("comment_review_snapshot_scope_mismatch");
  }
  const changedFiles = snapshot.files
    .filter((entry) => entryState(canonical, entry).changed)
    .map((entry) => entry.path)
    .sort();
  return {
    unchanged: changedFiles.length === 0,
    changedFiles,
    fileCount: snapshot.files.length,
  };
}

export function restoreCommentReviewSnapshot({ root, snapshotPath } = {}) {
  const snapshot = snapshotWithPath(snapshotPath);
  const canonical = assertSnapshotRoot(root, snapshot);
  const restoredFiles = [];
  for (const entry of snapshot.files) {
    const state = entryState(canonical, entry);
    if (!state.changed) continue;
    if (existsSync(state.absolute)) {
      const stat = lstatSync(state.absolute);
      if (!stat.isFile() || stat.isSymbolicLink()) {
        throw new Error(`comment_review_restore_target_invalid:${entry.path}`);
      }
    }
    const bytes = Buffer.from(entry.contentBase64, "base64");
    if (sha256(bytes) !== entry.sha256) throw new Error("comment_review_snapshot_corrupt");
    writeFileSync(state.absolute, bytes);
    try {
      chmodSync(state.absolute, entry.mode);
    } catch {
      // Best effort on platforms/filesystems without POSIX mode semantics.
    }
    restoredFiles.push(entry.path);
  }
  const verification = verifyCommentReviewSnapshot({ root: canonical, snapshotPath });
  if (!verification.unchanged) throw new Error("comment_review_restore_verification_failed");
  return { restoredFiles: restoredFiles.sort(), fileCount: snapshot.files.length };
}

export function discardCommentReviewSnapshot({ snapshotPath } = {}) {
  const target = resolve(String(snapshotPath || ""));
  if (!existsSync(target)) return { discarded: false };
  const stat = lstatSync(target);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("comment_review_snapshot_invalid");
  unlinkSync(target);
  return { discarded: true };
}

function readFilesList(path) {
  const parsed = JSON.parse(readFileSync(resolve(path), "utf8"));
  const raw = Array.isArray(parsed) ? parsed : parsed?.files;
  if (!Array.isArray(raw)) {
    throw new Error("comment_review_scope_file_list_invalid");
  }
  const files = [];
  for (const item of raw) {
    if (typeof item === "string") {
      files.push(item);
    } else if (item && typeof item === "object" && typeof item.path === "string") {
      files.push(item.path);
    } else {
      throw new Error("comment_review_scope_file_list_invalid");
    }
  }
  return files;
}

function takeOption(argv, name) {
  const index = argv.indexOf(name);
  if (index < 0) return null;
  if (index + 1 >= argv.length) throw new Error(`${name} requires a value`);
  const value = argv[index + 1];
  argv.splice(index, 2);
  return value;
}

async function main() {
  const argv = process.argv.slice(2);
  const command = argv.shift();
  if (!command) throw new Error(USAGE);
  let result;
  if (command === "capture") {
    const root = takeOption(argv, "--root");
    const filesPath = takeOption(argv, "--files");
    const snapshotPath = takeOption(argv, "--snapshot");
    if (!root || !filesPath || !snapshotPath || argv.length) throw new Error(USAGE);
    result = captureCommentReviewSnapshot({
      root,
      files: readFilesList(filesPath),
      snapshotPath,
    });
  } else if (command === "verify") {
    const root = takeOption(argv, "--root");
    const snapshotPath = takeOption(argv, "--snapshot");
    if (!root || !snapshotPath || argv.length) throw new Error(USAGE);
    result = verifyCommentReviewSnapshot({ root, snapshotPath });
    if (!result.unchanged) process.exitCode = 1;
  } else if (command === "restore") {
    const root = takeOption(argv, "--root");
    const snapshotPath = takeOption(argv, "--snapshot");
    if (!root || !snapshotPath || argv.length) throw new Error(USAGE);
    result = restoreCommentReviewSnapshot({ root, snapshotPath });
  } else if (command === "discard") {
    const snapshotPath = takeOption(argv, "--snapshot");
    if (!snapshotPath || argv.length) throw new Error(USAGE);
    result = discardCommentReviewSnapshot({ snapshotPath });
  } else {
    throw new Error(USAGE);
  }
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

if (isDirectInvocation(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    console.error(String(error?.message || error));
    process.exitCode = 2;
  }
}
