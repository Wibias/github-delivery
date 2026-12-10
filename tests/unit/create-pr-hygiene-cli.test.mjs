import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  unlinkSync,
  readdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { writeNewJson } from "../../scripts/lib/write-new-json.mjs";
import { commentReviewDigest } from "../../scripts/lib/comment-review-adjudication.mjs";

import { withExclusiveInstallLock } from "../../scripts/lib/install-lock.mjs";
import { createDeliveryWorkflowController, writeDeliveryWorkflowCheckpoint } from "../../scripts/lib/delivery-workflow-controller.mjs";
import { resolveDeliveryWorkflowProfile } from "../../scripts/lib/delivery-workflow-profiles.mjs";

const CLI = fileURLToPath(new URL("../../scripts/create-pr-hygiene.mjs", import.meta.url));
const GATE = fileURLToPath(new URL("../../scripts/pre-open-gate.mjs", import.meta.url));

function run(cwd, command, args) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, `${command} ${args.join(" ")}\n${result.stderr}\n${result.stdout}`);
  return String(result.stdout || "").trim();
}

function git(cwd, args) {
  return run(cwd, "git", args);
}

function commit(cwd, message) {
  git(cwd, ["add", "."]);
  git(cwd, ["commit", "-m", message]);
  return git(cwd, ["rev-parse", "HEAD"]);
}

for (const disputed of [false, true]) {
  test(`create-pr hygiene CLI preserves the original through ${disputed ? "adjudication" : "clean review"}`, () => {
    const root = mkdtempSync(join(tmpdir(), "github-delivery-hygiene-cli-"));
    const repo = join(root, "repo");
    const scopePath = join(root, "scope.json");
    const snapshotPath = join(root, "snapshot.json");
    const resultPath = join(root, "comment-result.json");
    const simplifyPath = join(root, "simplify.json");
    const outputPath = join(root, "hygiene.json");
    const resolutionPath = join(root, "adjudication.json");
    try {
      mkdirSync(repo);
      git(repo, ["init"]);
      git(repo, ["config", "user.email", "test@example.com"]);
      git(repo, ["config", "user.name", "github-delivery test"]);
      writeFileSync(join(repo, "ui.ts"), "export const value = 1;\n", "utf8");
      writeFileSync(join(repo, "a-retired.txt"), "-- retired heading\n", "utf8");
      const lines = Array.from({ length: 20 }, (_, i) => "Line " + (i + 1));
      lines[1] = "-- old heading";
      writeFileSync(join(repo, "z-notes.txt"), lines.join("\n") + "\n", "utf8");
      const base = commit(repo, "base");
      unlinkSync(join(repo, "a-retired.txt"));
      writeFileSync(join(repo, "b-new.txt"), "A new page\n", "utf8");
      lines[1] = "++ new heading";
      lines[18] = "Revised line 19";
      writeFileSync(join(repo, "z-notes.txt"), lines.join("\n") + "\n", "utf8");
      writeFileSync(
        join(repo, "ui.ts"),
        "export const value = 1;\n// Public API compatibility contract.\nexport const next = 2;\n",
        "utf8",
      );
      const head = commit(repo, "candidate");

      const prepare = [
        CLI,
        "prepare",
        "--root", repo,
        "--repo", "acme/widgets",
        "--base", base,
        "--head", head,
        "--scope", scopePath,
        "--snapshot", snapshotPath,
      ];
      run(repo, process.execPath, prepare);
      assert.equal(existsSync(snapshotPath), true);
      const scope = JSON.parse(readFileSync(scopePath, "utf8"));
      assert.deepEqual(scope.files, [
        { path: "b-new.txt", addedRanges: [{ start: 1, end: 1 }] },
        { path: "ui.ts", addedRanges: [{ start: 2, end: 3 }] },
        { path: "z-notes.txt", addedRanges: [{ start: 2, end: 2 }, { start: 19, end: 19 }] },
      ]);
      const originalScope = readFileSync(scopePath, "utf8");
      const originalSnapshot = readFileSync(snapshotPath, "utf8");
      const repeated = spawnSync(process.execPath, prepare, { cwd: repo, encoding: "utf8" });
      assert.notEqual(repeated.status, 0);
      assert.equal(readFileSync(scopePath, "utf8"), originalScope);
      assert.equal(readFileSync(snapshotPath, "utf8"), originalSnapshot);

      writeFileSync(resultPath, `${JSON.stringify({
        schemaVersion: 1,
        kind: "github-delivery/comment-review-result",
        scopeDigest: scope.scopeDigest,
        runId: scope.runId,
        classifications: [
          {
            path: "ui.ts",
            line: 2,
            disposition: disputed ? "DELETE" : "KEEP",
            reason: "public API contract",
          },
        ],
        coverage: scope.files.map(({ path, addedRanges }) => ({
          path, nonCommentRanges: path === "ui.ts" ? [{ start: 3, end: 3 }] : addedRanges,
        })),
        rootCauseFlags: [],
      }, null, 2)}\n`, "utf8");
      writeFileSync(simplifyPath, `${JSON.stringify({
        outcome: "clean",
        method: "simplify-pass",
        validationPassed: true,
      }, null, 2)}\n`, "utf8");

      const original = readFileSync(resultPath, "utf8");
      const originalDigest = commentReviewDigest(original);
      const finalize = [
        CLI,
        "finalize",
        "--root", repo,
        "--repo", "acme/widgets",
        "--base", base,
        "--head", head,
        "--scope", scopePath,
        "--snapshot", snapshotPath,
        "--result", resultPath,
        "--original-digest", originalDigest,
        "--author-context", "author-session",
        "--inspector-context", "inspector-session",
        "--simplify", simplifyPath,
        "--output", outputPath,
      ];
      if (disputed) {
        const noDecision = spawnSync(process.execPath, finalize, { cwd: repo, encoding: "utf8" });
        assert.match(noDecision.stderr, /changes_pending/);
        assert.equal(existsSync(snapshotPath), true);
        assert.equal(existsSync(outputPath), false);
        writeFileSync(resolutionPath, JSON.stringify({
          schemaVersion: 1, kind: "github-delivery/comment-review-adjudication",
          repo: scope.repo, baseSha: base, headSha: head, runId: scope.runId,
          scopeDigest: scope.scopeDigest, originalDigest,
          decisions: [{
            kind: "delete", path: "ui.ts", line: 2, verdict: "reject",
            reason: "This documents public compatibility, which neither neighboring declaration communicates.",
            evidence: [{ path: "ui.ts", line: 2, quote: "// Public API compatibility contract." }],
          }],
        }), "utf8");
        finalize.push("--resolution", resolutionPath, "--adjudicator-context", "adjudicator-session");
      }
      if (disputed) {
        run(repo, process.execPath, finalize);
        assert.equal(existsSync(snapshotPath), false);
      } else {
        const fault = join(root, "cleanup-fault.mjs");
        writeFileSync(fault, [
          'import fs from "node:fs";',
          'import { syncBuiltinESMExports } from "node:module";',
          'const unlink = fs.unlinkSync;',
          'fs.unlinkSync = (path) => {',
          '  if (path === ' + JSON.stringify(snapshotPath) + ') {',
          '    throw Object.assign(new Error("locked snapshot"), { code: "EBUSY" });',
          '  }',
          '  return unlink(path);',
          '};',
          'syncBuiltinESMExports();',
        ].join("\n"));
        const finished = JSON.parse(run(repo, process.execPath, [
          "--import", pathToFileURL(fault).href, ...finalize,
        ]));
        assert.deepEqual(finished.snapshotCleanupPending, { snapshotPath, reason: "EBUSY" });
        assert.equal(existsSync(snapshotPath), true);
        unlinkSync(snapshotPath);
      }
      const evidence = JSON.parse(readFileSync(outputPath, "utf8"));
      assert.equal(evidence.headSha, head);
      assert.equal(evidence.passes["no-comments"].outcome, disputed ? "adjudicated" : "clean");
      assert.equal(evidence.commentReview.original, original);
      assert.deepEqual(evidence.commentReview.scope.files, scope.files);
      assert.equal(readFileSync(resultPath, "utf8"), original);
      const checkpoint = join(root, "checkpoint.json");
      const profile = resolveDeliveryWorkflowProfile("create-pr-for-issue");
      const controller = createDeliveryWorkflowController({
        workflow: profile.workflow, repo: "acme/widgets", baseSha: base, headSha: head,
        graph: profile.graph, startPhase: "PREOPEN_GATE",
      });
      writeDeliveryWorkflowCheckpoint(checkpoint, controller.snapshot());
      const preOpen = [GATE, "acme/widgets", base, head, "--hygiene-file", outputPath, "--checkpoint", checkpoint];
      if (!disputed) {
        withExclusiveInstallLock(checkpoint + ".pre-open.lock", () => {
          const busy = spawnSync(process.execPath, preOpen, { cwd: repo, encoding: "utf8" });
          assert.equal(busy.status, 2);
          assert.match(busy.stderr, /install_lock_held/);
          assert.equal(JSON.parse(readFileSync(checkpoint, "utf8")).hygienePasses.noComments, null);
        });
      }
      const gate = spawnSync(process.execPath, preOpen, { cwd: repo, encoding: "utf8" });
      assert.equal(gate.stderr, "");
      assert.ok(JSON.parse(gate.stdout).decision);
      assert.equal(JSON.parse(readFileSync(checkpoint, "utf8")).hygienePasses.noComments.commentReview.original, original);

      if (disputed) {
        evidence.commentReview.resolution.decisions[0].evidence[0].quote = "stale citation";
      } else {
        evidence.schemaVersion = 1;
        delete evidence.commentReview;
      }
      writeFileSync(outputPath, JSON.stringify(evidence), "utf8");
      const rejected = spawnSync(process.execPath, preOpen, { cwd: repo, encoding: "utf8" });
      assert.notEqual(rejected.status, 0);
      assert.match(rejected.stderr, disputed ? /adjudication_source_mismatch/ : /original_receipt_required/);
      assert.equal(evidence.passes.simplify.outcome, "clean");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test("caller-authored no-comments opt-out text cannot mint routed publication evidence", () => {
  const root = mkdtempSync(join(tmpdir(), "github-delivery-hygiene-skip-"));
  const simplifyPath = join(root, "simplify.json");
  const outputPath = join(root, "hygiene.json");
  const head = "a".repeat(40);
  try {
    writeFileSync(simplifyPath, `${JSON.stringify({
      outcome: "skipped",
      method: "opt-out",
      reason: "without simplify",
    }, null, 2)}\n`, "utf8");
    const result = spawnSync(process.execPath, [
      CLI,
      "skip-no-comments",
      "--head", head,
      "--reason", "keep source comments",
      "--simplify", simplifyPath,
      "--output", outputPath,
    ], { cwd: root, encoding: "utf8" });
    assert.notEqual(result.status, 0);
    assert.match(`${result.stderr}\n${result.stdout}`, /pre_open_hygiene_skip_requires_trusted_user_intent/);
    assert.equal(existsSync(outputPath), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test("failed JSON write leaves a new destination available and does not replace existing artifacts", () => {
  const root = mkdtempSync(join(tmpdir(), "gd-json-artifact-"));
  const target = join(root, "receipt.json");
  try {
    assert.throws(() => writeNewJson(target, { record: 1 }, {
      write(fd) {
        writeFileSync(fd, '{"partial":', "utf8");
        throw new Error("simulated write error");
      },
    }), /simulated write error/);
    assert.deepEqual(readdirSync(root), []);
    writeNewJson(target, { record: 2 });
    assert.throws(() => writeNewJson(target, { record: 3 }), { code: "EEXIST" });
    assert.deepEqual(readdirSync(root), ["receipt.json"]);
    assert.deepEqual(JSON.parse(readFileSync(target, "utf8")), { record: 2 });
    const fallback = join(root, "portable.json");
    const noLinks = () => { throw Object.assign(new Error("unsupported links"), { code: "ENOTSUP" }); };
    let writes = 0;
    assert.throws(() => writeNewJson(fallback, { record: 3 }, {
      link: noLinks,
      write(fd, bytes) {
        if (++writes === 1) return writeFileSync(fd, bytes);
        writeFileSync(fd, '{"partial":');
        throw new Error("fallback write error");
      },
    }), /fallback write error/);
    assert.deepEqual(readdirSync(root), ["receipt.json"]);
    writeNewJson(fallback, { record: 4 }, { link: noLinks });
    assert.throws(() => writeNewJson(fallback, { record: 5 }, { link: noLinks }), { code: "EEXIST" });
    assert.deepEqual(JSON.parse(readFileSync(fallback, "utf8")), { record: 4 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
