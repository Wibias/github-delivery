<!-- policy-modules:start -->
Policy modules:
- policy-kernel
- mutation
- evidence
- git
- reviews
- stacks (when stack topology is detected)
<!-- policy-modules:end -->

# No-comments

**Trigger:** An explicit `no-comments`, `strip comments`, `comment inspector`, or `comment sicko` request on PR #N. Also composed into full review, re-review, merge-ready/fix, create-PR pre-open, and prepare-and-merge unless this request opts out (`skip no-comments`, `without no-comments`, `keep source comments`, `don't strip comments`). A bare `no comments` is not an opt-out.

Use `node "<github-delivery>/scripts/workflow-brief.mjs" no-comments` after routing. Decide run/skip with the same phrases as `scripts/lib/hygiene-passes.mjs`.

## Goal

Kill source comments that narrate or justify workarounds, and fix those workarounds at the root when apply is allowed. Keep comments that add verifiable technical information rather than restating the code. This is not a zero-comments ban.

## Primary rule

A source comment is **guilty** when it is narration or an alibi for a workaround.

Examples that must die:

- `// Phase 1: add cards`
- `// fine for now, skip validation`
- long `IMPORTANT` / `do not remove` / `too risky` sermons without scoped proof

A source comment is **innocent** only when it matches this list:

- legal or license headers
- public API doc comments that define a contract
- issue or RFC links for a constraint the code cannot express
- non-obvious behavior forced by an external dependency, platform, vendor, or protocol we cannot reshape in this PR
- `prettier-ignore` and style-only lint suppressions when the rule is faulty, pedantic, or style-only
- Mathematical or algorithmic rationale, non-obvious safety/correctness invariants, resource lifetime or dependencies, and architecture trade-offs that code or a name cannot express on its own.
- Test setup or measurement limits needed to interpret an assertion, and didactic rationale needed to reuse an executable example. Merely labeling a step or describing a visible outcome is not enough.

An internal choice is not automatically a workaround. Raise a **root-cause flag** only if current source establishes a concrete defect or misleading implementation the comment is covering. Prefer a local repair; do not make a rename, extraction, or relocation mandatory just because an explanation is useful.

Correctness or safety suppressions (`eslint-disable` for a real-bug rule, `@ts-ignore`, `@ts-expect-error`, and equivalents) are guilty. Kill the suppression and raise a root-cause flag on the guilty symbol.

Hunt nearby code before judging a claimed keep. A keep survives only with scoped proof that it matches the innocent list. After the hunt, if it is still an alibi, delete it. Leaving an unproven alibi in place is a failed pass.

Do not polish an alibi into a shorter comment. Delete it. The comment inspector never writes application code. The parent lands the accepted deletion and any root-cause flag.

## Independent reviewer

When the host can spawn a subagent, the parent **must spawn** the **comment inspector** with one immutable scope. The parent must not restate the inspector rules. Load `agents/comment-inspector.md` as that agent's prompt. Do not hunt comments in the same agent that wrote the code.

### Per-run isolation

Every spawned inspector invocation gets one unique review-run ID and one unique temporary run directory outside the repository. Generate the scope into that directory and pass the same ID with `--run-id` when `scripts/comment-review-scope.mjs` is used directly. The resulting scope digest therefore binds repository diff scope and invocation identity.

The parent and inspector **must not discover, open, grep, import, copy, or otherwise read a previous run's `comment-review-result`**, even when it belongs to the same PR and exact same head. Previous inspector conclusions may be retained as historical audit evidence by the owning workflow, but they are not input to a new independent classification. Do not use broad directory scans to find a convenient result file. The parent supplies the exact current-run scope path and accepts only the exact current-run result path.

When a generated scope contains `runId`, the final `github-delivery/comment-review-result` must contain the identical `runId`. `validateCommentReviewResult` rejects missing or mismatched run identity before semantic inspection. This prevents a previous result from being reused on a later invocation even when the base/head and added-line scope are otherwise identical.

For `create-pr-from-local-work`, scope is executable rather than model-selected: run `scripts/create-pr-hygiene.mjs prepare` exactly as that workflow specifies. It derives `github-delivery/comment-review-scope` from the candidate's **new-side added diff lines**, writes the scope file, and captures the guarded byte snapshot. Give the inspector that generated scope file; do not substitute whole changed files, an independently grepped comment list, or a newly reconstructed diff. The inspector may read nearby context outside the generated ranges only to judge an in-scope comment.

For other workflows that compose no-comments, retain their declared exact parent file/diff scope and create the pre-spawn byte snapshot with `scripts/comment-review-guard.mjs capture --root <repo-root> --files <scope-json> --snapshot <temp-file>` unless their owning workflow supplies an equivalent deterministic wrapper. When `comment-review-scope.mjs` builds the scope, use `--run-id <current-review-run-id>` and write both scope and result under the unique current-run directory.

The inspector is report-only. It must never edit files, delete comments, reformat code, or otherwise mutate the workspace. It must not classify comments or raise root-cause flags outside that scope. Its durable output is one final structured result, never progress narration or provisional classifications.

For create-PR, the final result is `schemaVersion: 1`, `kind: "github-delivery/comment-review-result"`, with the generated `scopeDigest` and `runId`, plus `classifications`, `rootCauseFlags` (explicitly empty if none), and `coverage`. Emit a classification for each added comment line (including added continuation lines) as `{ path, line, disposition, reason }`. For every scoped file, emit one `{ path, nonCommentRanges: [{ start, end }] }` in `coverage` for the other added lines; use an empty array when all its added lines are comment lines. The two sets must cover the exact added-line scope with no omissions or overlap. Root-cause flags must refer to a DELETE classification and supply its `path`, `line`, `symbol` and `reason`. The inspector determines what is a comment in its language context; set coverage is not a parser or a truth check.

Before trusting any reviewer result, the owning workflow must verify the byte boundary. For local create-PR, `create-pr-hygiene.mjs finalize` performs that verification. For other workflows, run `scripts/comment-review-guard.mjs verify --root <repo-root> --snapshot <temp-file>` directly.

If verification reports reviewer mutation, run `scripts/comment-review-guard.mjs restore --root <repo-root> --snapshot <temp-file>` to **restore the exact pre-spawn bytes**, reject that reviewer result, and use the parent fallback (or the one permitted rerun). This rollback is safe only because the scoped files have **no concurrent writer** during the reviewer window. Never use rollback to overwrite known parent/user edits made after capture; such concurrency is a workflow violation and must fail closed instead.

A reviewer failure cannot leave workspace mutations because reviewer mutation is forbidden and the byte guard verifies the boundary. If the subagent returns an error, is interrupted, or fails before a valid final report, discard partial/provisional output, verify/restore the snapshot as needed, and run the **parent fallback**; do not infer whether the reviewer "probably" applied anything. If spawn is unavailable or rejected by the host before execution begins, run the same keep-list as a separate parent fallback phase, as if this agent did not write the code. Missing or failed spawn is not itself a failed hunt.

After an unchanged reviewer window is proven, discard the temporary byte copy before applying parent-owned changes. Create-PR finalization discards the snapshot only on success. A pending finding keeps it for a read-only adjudication on the same candidate; if finalization reports `comment_review_guard_changed_restore_required`, it deliberately leaves the snapshot available for the required restore. Do not retain source snapshots as workflow evidence.

## Parent inspector

Inspect only the exact current-run final report after the byte guard verifies an unchanged reviewer window. Structural rejection includes:

- any claimed or observed reviewer workspace mutation
- scope escapes, including any classification or flag outside the immutable scope
- a missing or mismatched run ID when the scope is run-bound
- provisional or contradictory classifications in the report

A structurally valid report can still contain a **substantive disagreement**: a protected comment classified DELETE, a flag with an incorrect reason, or a claim that intentional code is a workaround. Keep such a report intact and use adjudication. A detached flag (no matching in-scope DELETE) is a structural error instead.

For create-PR, the structured result validator checks complete coverage, scope, run and flag attachment. The parent owns all mutations and can dispute a finding, but cannot close its own dispute.

The parent applies accepted comment deletions only after the report passes inspection. The parent also owns every in-scope root-cause fix or cheap encoding allowed by the current mutation mode. Reviewer output is evidence, never a workspace mutation boundary.

Root-cause flags on our-code surprises stay actionable. Do not retain those comments merely because the reviewer was report-only.

One **formally invalid report** may be rerun with the validation failure named (for example, incomplete coverage, a wrong run or scope, or a failed byte guard after the required restore). A **second rejected report fails** the pass; rejection here means formal invalidity, not disagreement with a finding. Use a new run ID and directory; do not feed the rejected report to the replacement inspector.

A **formally valid report with a disputed finding** is not grounds for a rerun. Keep the original result, run and scope; resolve the disagreement through independent adjudication below. A fresh review after an accepted fix changes the candidate revision; it is not a replacement for a disputed report on the unchanged revision.

## Disputed finding provenance

Apply [review finding triage](review-finding-triage.md). The author can propose counterevidence, not decide the dispute. Use the existing independent read-only review context mechanism: the author, inspector and adjudicator must be separate invocations. Supply the adjudicator the unchanged original and its digest, exact scope and committed source, and clearly label any proposed counterevidence as a claim to check. Receive its structured response directly in the native tool or separate user-operated session. Record context IDs from those actual invocations independently of any names claimed in JSON. Do not have the author write or modify either response. No second context is needed for an independently produced result without findings. The author-only fallback can support diagnosis, not issue create-PR evidence.

Use `schemaVersion: 1`, `kind: "github-delivery/comment-review-adjudication"` with `repo`, `baseSha`, `headSha`, `runId`, `scopeDigest` and `originalDigest` from the exact run. Return `decisions` with `{ kind, path, line, verdict, reason, evidence }`, adding `symbol` for `root-cause` rows. Each `delete` and `root-cause` is separate even when they share a line. Use `reject` only for a demonstrably incorrect finding, with exact committed source line(s) as `{ path, line, quote }` and a reason connecting that source to the finding. Every cited file must be in the frozen scope's file list; citation lines within those files may fall outside the added ranges. At least one citation must be in the finding's file. You may consult unchanged files for context, but they are not accepted as citation paths in the receipt. Confirmed or unresolved findings do not close; apply justified fixes and run a fresh review on the new revision. Do not rerun or substitute a clean receipt to discard a valid disputed original. If the required separate context is unavailable, the disputed finding stays open.

GitHub Delivery validates completeness, bindings and exact citations, not the identity behind a local file or the soundness of a person's reasoning. This is **procedural independence**, not OS or credential isolation. No caller-supplied signing key is accepted. A hostile process with the same writable operating-system identity can still replace local evidence; the ordinary mutation authority is unchanged and does not attest reviewer identity.

## Apply vs report

| Situation | What happens |
|---|---|
| Own PR, current mode already has `push_code` | Parent auto-applies accepted in-scope kills, root-cause flag fixes, and cheap encodings of proven innocent comments |
| Own PR, read-only / no `push_code` | Report-only. Do not upgrade mutation mode |
| Foreign PR | Report-only. Deliver findings to the PR owner. Write nothing |
| Out-of-scope root cause | Parent deletes the alibi when mutation is already allowed. Leave the leftover workaround as a **merge-ready blocker**. Do not claim merge-ready or publication |

Cheap encodings are an in-scope type, test, lint, or CI rule that makes a **proven innocent** comment unnecessary. Apply those when the apply row allows it, then delete the comment. Keep an innocent-list comment when no cheap encoding exists. Do not encode an alibi.

Root-cause flag fixes are the smallest in-scope root cause: delete a dead path, drop a parameter, use the real API, or reshape so the behavior is obvious. Do not add a symptom guard. Do not widen the PR fence.

## Failure

A failed no-comments pass **blocks the review verdict**, merge-ready claim, and create-PR publication:

- two formally invalid reviewer reports in a row
- the reviewer claims workspace mutation, escapes scope, or still produces an invalid final report after one rerun
- the byte guard cannot verify or restore the exact scoped pre-spawn state
- a concurrent writer touched scoped files during the reviewer window
- a run-bound result is missing its current run ID or carries another invocation's run ID
- own PR with `push_code` already allowed, and an accepted in-scope kill or root-cause flag was not landed by the parent
- an unproven alibi comment was left in place
- a leftover workaround after a deleted alibi remains (in-scope unlanded, or out-of-scope named as a merge-ready blocker)

Not a failure: nothing to delete; first invalid report rejected and rerun accepted; parent fallback outside create-PR evidence; foreign or read-only report-only completion; this request opted out. An **opted-out pass does not run** and cannot fail.

Ship-gate, mutation, ownership, and foreign-PR rules still outrank this pass.

## Order when composed

1. No-comments (unless opted out).
2. Existing bug / security / spec / feedback / CI work.
3. Simplify via `references/simplify-pr.md` (unless opted out).
4. If the head changed, re-validate with both passes disabled.

At most one completed no-comments pass per reviewed head; the single retry for a formally invalid report does not count as completion. The comment inspector never reshapes the workspace. The parent lands accepted in-scope deletions and root-cause flags during apply / later correctness work before claiming merge-ready. For local create-PR, any confirmed DELETE/root-cause result prevents `create-pr-hygiene finalize` from issuing clean evidence until the parent lands the change and reruns on the new head. A disputed finding is never relabeled as clean; the retained original and a complete independent adjudication are needed for unchanged-head completion.

## Report

Name deletion count, restored comments, reruns, in-scope fixes, encodings, leftover merge-ready blockers, and any skip reason (`skipped no-comments: without no-comments`). The inspector emits only its final report; no progress narration or provisional keep/kill decisions belong in the durable result.
