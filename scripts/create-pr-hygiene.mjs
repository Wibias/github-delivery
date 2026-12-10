#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  captureCommentReviewSnapshot,
  discardCommentReviewSnapshot,
  verifyCommentReviewSnapshot,
} from "./comment-review-guard.mjs";
import {
  assertCommentReviewCheckout, commentReviewSourceLines, deriveCommentReviewScope,
} from "./lib/comment-review-candidate.mjs";
import { validateBoundCommentReviewScope } from "./lib/comment-review-adjudication.mjs";
import { isDirectInvocation } from "./lib/direct-invocation.mjs";
import { writeNewJson } from "./lib/write-new-json.mjs";
import {
  buildPreOpenHygieneEvidence,
  validatePreOpenHygieneEvidence,
} from "./lib/pre-open-hygiene-evidence.mjs";

const USAGE = `Usage:
  node scripts/create-pr-hygiene.mjs prepare --root ROOT --repo OWNER/REPO --base REF --head REF --scope FILE --snapshot FILE
  node scripts/create-pr-hygiene.mjs finalize --root ROOT --repo OWNER/REPO --base REF --head SHA --scope FILE --snapshot FILE --result FILE --original-digest DIGEST --author-context ID --inspector-context ID [--resolution FILE --adjudicator-context ID] --simplify FILE --output FILE
  node scripts/create-pr-hygiene.mjs skip-no-comments --head SHA --reason TEXT --simplify FILE --output FILE`;

function takeOption(argv, name, { required = true } = {}) {
  const index = argv.indexOf(name);
  if (index < 0) {
    if (required) throw new Error(`${name} requires a value`);
    return null;
  }
  if (index + 1 >= argv.length) throw new Error(`${name} requires a value`);
  const value = argv[index + 1];
  argv.splice(index, 2);
  return value;
}

function assertNoUnknown(argv) {
  if (argv.length) throw new Error(`unexpected argument: ${argv[0]}\n${USAGE}`);
}

function readJson(path, label) {
  try {
    return JSON.parse(readFileSync(resolve(path), "utf8"));
  } catch (error) {
    throw new Error(`${label}_invalid_json:${error?.message || error}`);
  }
}

function cleanSnapshot(snapshotPath) {
  try {
    discardCommentReviewSnapshot({ snapshotPath });
    return null;
  } catch (error) {
    return { snapshotPath: resolve(snapshotPath), reason: error.code || error.message };
  }
}

function prepare(argv) {
  const root = takeOption(argv, "--root");
  const repo = takeOption(argv, "--repo");
  const base = takeOption(argv, "--base");
  const head = takeOption(argv, "--head");
  const scopePath = takeOption(argv, "--scope");
  const snapshotPath = takeOption(argv, "--snapshot");
  assertNoUnknown(argv);

  const scope = deriveCommentReviewScope(root, { repo, baseRef: base, headRef: head, runId: randomUUID() });
  validateBoundCommentReviewScope(scope);
  const files = scope.files.map((entry) => entry.path);
  assertCommentReviewCheckout(root, scope);
  const snapshot = files.length
    ? captureCommentReviewSnapshot({ root, files, snapshotPath, scopeDigest: scope.scopeDigest })
    : { fileCount: 0, totalBytes: 0, files: [] };
  try {
    writeNewJson(scopePath, scope);
  } catch (error) {
    const cleanup = files.length ? cleanSnapshot(snapshotPath) : null;
    if (cleanup) process.emitWarning("Snapshot cleanup pending: " + JSON.stringify(cleanup));
    throw error;
  }
  return {
    schemaVersion: 1,
    kind: "github-delivery/create-pr-hygiene-prepare",
    scopePath: resolve(scopePath),
    snapshotPath: files.length ? resolve(snapshotPath) : null,
    scopeDigest: scope.scopeDigest,
    fileCount: files.length,
    snapshot,
  };
}

function finalize(argv) {
  const root = takeOption(argv, "--root");
  const repo = takeOption(argv, "--repo");
  const base = takeOption(argv, "--base");
  const head = takeOption(argv, "--head");
  const scopePath = takeOption(argv, "--scope");
  const snapshotPath = takeOption(argv, "--snapshot");
  const resultPath = takeOption(argv, "--result");
  const originalDigest = takeOption(argv, "--original-digest");
  const authorContext = takeOption(argv, "--author-context");
  const inspectorContext = takeOption(argv, "--inspector-context");
  const adjudicatorContext = takeOption(argv, "--adjudicator-context", { required: false });
  const resolutionPath = takeOption(argv, "--resolution", { required: false });
  const simplifyPath = takeOption(argv, "--simplify");
  const outputPath = takeOption(argv, "--output");
  assertNoUnknown(argv);
  const scope = validateBoundCommentReviewScope(readJson(scopePath, "comment_review_scope"), { repo, headSha: head });
  const expectedScope = deriveCommentReviewScope(root, { repo, baseRef: base, headRef: head, runId: scope.runId });
  validateBoundCommentReviewScope(scope, { expectedScope });
  const scopedFiles = scope.files;
  let guardVerification;
  if (scopedFiles.length === 0) {
    guardVerification = { unchanged: true, changedFiles: [], fileCount: 0 };
  } else {
    guardVerification = verifyCommentReviewSnapshot({
      root, snapshotPath, scopeDigest: scope.scopeDigest, expectedFiles: scopedFiles.map(({ path }) => path),
    });
    if (!guardVerification.unchanged) {
      throw new Error("comment_review_guard_changed_restore_required");
    }
  }

  assertCommentReviewCheckout(root, scope);
  const original = readFileSync(resolve(resultPath));
  const decoded = original.toString("utf8");
  if (!Buffer.from(decoded).equals(original)) throw new Error("comment_review_original_invalid_utf8");
  const evidence = buildPreOpenHygieneEvidence({
    commentReview: {
      scope, original: decoded, originalDigest, authorContext, inspectorContext, adjudicatorContext,
      resolution: resolutionPath ? readJson(resolutionPath, "comment_review_adjudication") : null,
    },
    expectedScope,
    sourceLine: commentReviewSourceLines(root, head),
    guardVerification,
    simplify: readJson(simplifyPath, "simplify_result"),
    headSha: head,
  });
  writeNewJson(outputPath, evidence);
  const snapshotCleanupPending = scopedFiles.length ? cleanSnapshot(snapshotPath) : null;
  return {
    schemaVersion: 1,
    kind: "github-delivery/create-pr-hygiene-finalize",
    ...(snapshotCleanupPending ? { snapshotCleanupPending } : {}),
    outputPath: resolve(outputPath),
    headSha: evidence.headSha,
    passes: evidence.passes,
  };
}

function skipNoComments(argv) {
  const head = takeOption(argv, "--head");
  const reason = takeOption(argv, "--reason");
  const simplifyPath = takeOption(argv, "--simplify");
  const outputPath = takeOption(argv, "--output");
  assertNoUnknown(argv);

  const evidence = validatePreOpenHygieneEvidence({
    schemaVersion: 2,
    kind: "github-delivery/pre-open-hygiene-evidence",
    headSha: head,
    passes: {
      "no-comments": {
        outcome: "skipped",
        method: "opt-out",
        reason,
      },
      simplify: readJson(simplifyPath, "simplify_result"),
    },
  }, { headSha: head });
  writeNewJson(outputPath, evidence);
  return {
    schemaVersion: 1,
    kind: "github-delivery/create-pr-hygiene-skip-no-comments",
    outputPath: resolve(outputPath),
    headSha: evidence.headSha,
    passes: evidence.passes,
  };
}

async function main() {
  const argv = process.argv.slice(2);
  const command = argv.shift();
  let result;
  if (command === "prepare") result = prepare(argv);
  else if (command === "finalize") result = finalize(argv);
  else if (command === "skip-no-comments") result = skipNoComments(argv);
  else throw new Error(USAGE);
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
