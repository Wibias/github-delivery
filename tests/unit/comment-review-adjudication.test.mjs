import assert from "node:assert/strict";
import test from "node:test";
import {
  commentReviewDigest, validateCommentReviewProof,
} from "../../scripts/lib/comment-review-adjudication.mjs";
import { commentProof, inspectorResult } from "../fixtures/comment-review-proof.mjs";

const residency = "residency.mjs";
const visibility = "visibility.mjs";
const preview = "prepare-prism.mjs";
const math = "  // An opaque inner convex box projects to a convex polygon (positive depths).";
const lifetime = "  // Smaller images can introduce a second shared resource while the";
const mkdir = "await mkdir(out); // refuse to overwrite prior previews";
const patch = [
  "+++ b/" + residency, "@@ -0,0 +246,2 @@", "+" + lifetime, "+  // outgoing view still holds the original.",
  "+++ b/" + visibility, "@@ -0,0 +200,2 @@", "+" + math, "+  const hull = projectBox(box);",
  "+++ b/" + preview, "@@ -0,0 +14 @@", "+" + mkdir,
].join("\n");

function fixture() {
  const proof = commentProof({ patch });
  const result = inspectorResult(proof.scope);
  result.coverage[0].nonCommentRanges = [];
  result.coverage[1].nonCommentRanges = [{ start: 201, end: 201 }];
  result.coverage[2].nonCommentRanges = [];
  result.classifications = [
    { path: residency, line: 246, disposition: "DELETE", reason: "Replace prose with a named helper" },
    { path: residency, line: 247, disposition: "KEEP", reason: "States when both variants remain live" },
    { path: visibility, line: 200, disposition: "DELETE", reason: "The projection helper already describes it" },
    { path: preview, line: 14, disposition: "KEEP", reason: "States the output path policy" },
  ];
  result.rootCauseFlags = [{
    path: residency, line: 246, symbol: "chooseQuality", reason: "Mixed tiers imply an unclear budget algorithm",
  }];
  proof.adjudicatorContext = "adjudicator-session";
  record(proof, result);
  proof.resolution = {
    schemaVersion: 1, kind: "github-delivery/comment-review-adjudication",
    repo: proof.scope.repo, baseSha: proof.scope.baseRef, headSha: proof.scope.headRef,
    scopeDigest: proof.scope.scopeDigest, runId: proof.scope.runId, originalDigest: proof.originalDigest,
    decisions: [
      decision("delete", residency, 246, lifetime, "The outgoing tier may still be resident, so reducing the incoming tier can increase the transition footprint."),
      { ...decision("root-cause", residency, 246, lifetime, "There is no defect implied by a nonmonotone shared-texture budget; the bounded search evaluates overlap explicitly."), symbol: "chooseQuality" },
      decision("delete", visibility, 200, math, "Positive depth is the condition for preserving convexity under perspective division, not a restatement of the projection call."),
    ],
  };
  return { proof, result };
}

function decision(kind, path, line, quote, reason) {
  return { kind, path, line, verdict: "reject", reason, evidence: [{ path, line, quote }] };
}

function record(proof, result) {
  proof.original = JSON.stringify(result) + "\n";
  proof.originalDigest = commentReviewDigest(proof.original);
}

const sourceLine = (path, line) =>
  new Map([[residency + ":246", lifetime], [visibility + ":200", math], [preview + ":14", mkdir]]).get(path + ":" + line);

test("independent adjudication can close the P1–P4 lifetime, projection and chooseQuality findings separately", () => {
  const { proof } = fixture();
  const original = proof.original;
  assert.equal(validateCommentReviewProof(proof, { sourceLine }), "comment-inspector-adjudicated");
  assert.equal(proof.original, original);
});

test("redundant mkdir narration and a confirmed root cause still block", () => {
  const { proof, result } = fixture();
  result.classifications.at(-1).disposition = "DELETE";
  record(proof, result);
  proof.resolution.originalDigest = proof.originalDigest;
  proof.resolution.decisions.push({ ...decision("delete", preview, 14, mkdir, "This only restates the non-recursive mkdir behavior."), verdict: "accept" });
  assert.throws(() => validateCommentReviewProof(proof, { sourceLine }), /changes_pending/);

  const other = fixture().proof;
  other.resolution.decisions[1].verdict = "accept";
  assert.throws(() => validateCommentReviewProof(other, { sourceLine }), /changes_pending/);
});

test("receipts cover every scoped file and line exactly once, and explicitly report flags", () => {
  for (const change of [
    (result) => result.coverage.pop(),
    (result) => result.classifications.pop(),
    (result) => { result.coverage[0].nonCommentRanges = [{ start: 246, end: 246 }]; },
    (result) => { result.coverage[1].nonCommentRanges = [{ start: 201, end: 202 }]; },
    (result) => { result.coverage[1] = result.coverage[0]; },
    (result) => { delete result.rootCauseFlags; },
  ]) {
    const { proof, result } = fixture();
    change(result);
    record(proof, result);
    assert.throws(() => validateCommentReviewProof(proof), /coverage_incomplete|flags_required/);
  }
  assert.equal(validateCommentReviewProof(commentProof()), "comment-inspector");
});

test("unanswered, unsupported, duplicate and detached adjudication decisions fail closed", () => {
  for (const [change, error] of [
    [(proof) => { delete proof.resolution; }, /changes_pending/],
    [(proof) => proof.resolution.decisions.pop(), /adjudication_incomplete/],
    [(proof) => { proof.resolution.decisions[0].reason = ""; }, /changes_pending/],
    [(proof) => { proof.resolution.decisions[0].evidence[0].quote = "not in the current revision"; }, /source_mismatch/],
    [(proof) => proof.resolution.decisions.push(proof.resolution.decisions[0]), /unmatched_finding/],
    [(proof) => { proof.resolution.decisions[1].symbol = "otherSymbol"; }, /unmatched_finding/],
    [(proof) => { proof.adjudicatorContext = proof.authorContext.toUpperCase(); }, /independent_adjudicator_required/],
    [(proof) => { proof.adjudicatorContext = proof.inspectorContext; }, /independent_adjudicator_required/],
    [(proof) => { proof.inspectorContext = proof.authorContext; }, /independent_inspector_required/],
  ]) {
    const { proof } = fixture();
    change(proof);
    assert.throws(() => validateCommentReviewProof(proof, { sourceLine }), error);
  }
});

test("exact original bytes, repository, revision, run and scope are bound", () => {
  for (const field of ["repo", "baseSha", "headSha", "runId", "scopeDigest", "originalDigest"]) {
    const { proof } = fixture();
    proof.resolution[field] += "-other";
    assert.throws(() => validateCommentReviewProof(proof), /adjudication_scope_mismatch/, field);
  }
  const { proof, result } = fixture();
  proof.original += " ";
  assert.throws(() => validateCommentReviewProof(proof), /original_digest_mismatch/);
  result.runId = "other-run";
  record(proof, result);
  assert.throws(() => validateCommentReviewProof(proof), /result_run_mismatch/);
  assert.throws(() => validateCommentReviewProof(proof, { repo: "other/widgets" }), /bound_scope_mismatch/);
});
