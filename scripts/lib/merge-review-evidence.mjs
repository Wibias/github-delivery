import { createHash } from "node:crypto";
import {
  extractTldrBullets,
  findCompletedVerdictsForHead,
} from "./verdict-publication.mjs";
import { authorityVerifierConfiguration } from "./mutation-execution-context.mjs";
import { parseFullReviewMarker } from "./review-verdict-marker.mjs";
import { verifyReviewVerdictProvenance } from "./review-verdict-provenance.mjs";
import { verdictAuthorityPolicy } from "./verdict-authority-policy.mjs";

const REQUIRED_AXES = ["bugs", "security", "spec/standards"];
const INCOMPLETE_VALUE_RE = /\b(?:pending|unknown|not\s+run|not\s+reviewed|missing|incomplete|blocked)\b/i;

function commentLogin(comment = {}) {
  return String(comment?.user?.login || comment?.author?.login || "").toLowerCase();
}

function reviewAuthority(entry, { policy, authorityVerifier, env, readFile, repo, pr, head, bullets }) {
  const { body, id } = entry.comment;
  // An ordinary broker publication carries no signature. An explicit verifier
  // or a signed review still requires verification even if the user opted out.
  const signed = /<!--\s*github-delivery:review-authority\b/i.test(body);
  if (!policy.enforceProvenance && authorityVerifier === undefined && !signed) {
    const marker = parseFullReviewMarker(body);
    const number = bullets.pr?.match(/^`?#(\d+)\b/)?.[1];
    if (!id || marker?.runId !== entry.runId || marker?.head !== head || Number(number) !== pr
      || !/^##[ \t]+\[GD\][ \t]+Verdict:[ \t]*approve-comment[ \t]*\r?\n/i.test(body.trimStart())) {
      throw new Error("merge_review_publication_invalid");
    }
    return null;
  }

  const verifier = authorityVerifier === undefined
    ? authorityVerifierConfiguration({ env, readFile })
    : authorityVerifier;
  if (!verifier) throw new Error("merge_review_authority_verifier_missing");
  const provenance = verifyReviewVerdictProvenance({
    comment: entry.comment, repo, pr, head, authorityVerifier: verifier,
  });
  if (!provenance.valid) {
    throw new Error(`merge_review_authority_missing:${provenance.reason || "unverified_verdict"}`);
  }
  return provenance.authority;
}

export function mergeReviewEvidenceForSnapshot(
  snapshot = {},
  { authorityVerifier = undefined, env = process.env, readFile = undefined, config = undefined } = {},
) {
  const head = String(snapshot?.headOid || "").toLowerCase();
  if (!head) throw new Error("merge_review_head_missing");
  const repo = String(snapshot?.repo || "");
  const pr = Number(snapshot?.pr);
  if (!repo || !Number.isInteger(pr) || pr <= 0) {
    throw new Error("merge_review_target_missing");
  }
  const viewer = String(snapshot?.evidence?.viewer?.login || "").toLowerCase();
  if (!viewer) throw new Error("merge_review_viewer_missing");
  const comments = snapshot?.evidence?.feedback?.issueComments;
  if (!Array.isArray(comments)) throw new Error("merge_review_comments_missing");

  const completed = findCompletedVerdictsForHead({ comments, head }).filter(
    (entry) => commentLogin(entry.comment) === viewer,
  );
  if (!completed.length) {
    throw new Error("merge_review_evidence_missing: no completed same-head github-delivery verdict from the authenticated actor");
  }

  const policy = verdictAuthorityPolicy({ env, config });
  const latest = completed.at(-1);
  if (latest.label !== "approve-comment") {
    throw new Error(`merge_review_not_approved:${latest.label || "missing"}`);
  }

  const bullets = extractTldrBullets(latest.comment?.body || "");
  for (const axis of REQUIRED_AXES) {
    const value = String(bullets[axis] || "").trim();
    if (!value || INCOMPLETE_VALUE_RE.test(value)) {
      throw new Error(`merge_review_axis_incomplete:${axis}`);
    }
  }

  const authority = reviewAuthority(latest, { policy, authorityVerifier, env, readFile, repo, pr, head, bullets });
  return Object.freeze({
    head,
    actor: viewer,
    commentId: latest.comment?.id ?? null,
    url: latest.comment?.html_url || latest.comment?.url || null,
    runId: latest.runId,
    label: latest.label,
    axes: Object.fromEntries(REQUIRED_AXES.map((axis) => [axis, bullets[axis]])),
    authorityMode: policy.authorityMode,
    trusted: authority?.verified === true,
    bodySha256: createHash("sha256").update(latest.comment.body).digest("hex"),
    authorityScopeSha256: authority?.claims?.scopeSha256 ?? null,
    authorityNonce: authority?.claims?.nonce ?? null,
    approvalMethod: authority?.claims?.approvalMethod ?? null,
  });
}

export function assertSameMergeReviewEvidence(expected = {}, snapshot = {}, options = {}) {
  const observed = mergeReviewEvidenceForSnapshot(snapshot, options);
  for (const field of [
    "head",
    "actor",
    "commentId",
    "runId",
    "label",
    "authorityMode",
    "trusted",
    "bodySha256",
    "authorityScopeSha256",
    "authorityNonce",
    "approvalMethod",
  ]) {
    if (observed[field] !== expected[field]) {
      throw new Error(
        `merge_review_evidence_changed:${field}: expected ${expected[field] ?? "missing"}, observed ${observed[field] ?? "missing"}`,
      );
    }
  }
  return observed;
}
