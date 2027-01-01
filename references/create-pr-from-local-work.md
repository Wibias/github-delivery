<!-- policy-modules:start -->
Policy modules:
- policy-kernel
- mutation
- evidence
- git
- ci
- publication
- runtime-verification (when a project-local verify-* skill exists and the candidate changes observable runtime behavior or has material runtime risk)
<!-- policy-modules:end -->

# Create PR from local work

**Trigger:** “create pr”, “open a PR for these changes”, “push this and create a PR”, or equivalent publication requests where the source is already-existing local work and no issue is supplied.

## Goal

Publish exactly the intended local change as one pull request without inventing issue context or unrelated lifecycle work.

This workflow is deliberately separate from `create-pr-for-issue.md`. **Do not infer an issue from arbitrary numbers, commit text, or PR wording.** Do not run issue research, assign an issue, or publish an issue comment unless the user separately asks for those effects. A conventional current-branch name may provide one bounded branch-derived issue candidate only under the verified closing-link rule below; that does not switch this workflow into issue-owned delivery.

### Verified branch-derived closing link

Only derive a candidate from a branch whose entire name matches the accepted pattern `^[^/]+/([1-9][0-9]*)-[^/]+$`, where the capture is the issue number at the start of the work slug. The branch must contain no second standalone decimal token after that captured number. `feat/239-integrations-legacy-cleanup` therefore yields candidate `#239`; branches with zero matches, branches with multiple issue-like numbers such as `feat/239-fix-241`, or branches that merely contain a number elsewhere yield no candidate. Never choose the first or last number from an ambiguous branch.

Before publication, fetch only the designated candidate from the already-resolved `OWNER/REPO` and read its `number`, `state`, `title`, `body`, and URL. Require `state=OPEN` and the same repository identity. Compare that issue evidence against the exact local base/head SHAs, changed paths, base-to-head diff summary, and commit subjects. Add a closing link only when those sources establish a material scope match; insufficient evidence is a mismatch, not permission to infer. Do not search arbitrary commit/body numbers for alternatives.

Reject the candidate and add no inferred closing link when the branch has zero matches, the branch has multiple issue-like numbers, the issue is missing, the issue is closed, the issue belongs to a different repository, or the issue scope is mismatched/insufficient for the local work. If and only if the candidate passes every check, include exactly one `Closes #N` closing reference in the intended PR body before the publication plan is locked. Do not assign or comment on the issue, change its labels/state directly, or add any other issue-side effect unless the user separately requested that action. Keep the local-work route and all of its normal publication gates.

## Execution lock

Immediately after routing and resolving the target `OWNER/REPO` plus the full current candidate HEAD, run `node scripts/workflow-brief.mjs create-pr-from-local-work --repo OWNER/REPO --head HEAD_SHA`. The default brief lists document paths and hashes, the authoritative phase, and the next commands. Use `--full` only when the complete policy packet is needed. The command atomically creates or reuses the deterministic persistent controller checkpoint for that exact repository + workflow + routed-head identity. Use the returned `controller.checkpointPath` as `<workflow-checkpoint>` for every later controller, pre-open, planner, and mutation command.

Bootstrap once per repository + routed-head identity during normal execution. If conversation/process context is lost, rerunning the **exact same bound command** is checkpoint recovery, not route re-decision: it must return the same checkpoint and preserve its current phase/state. A different repository or routed head gets a different checkpoint. Do not inspect prior PR artifacts, repository history, or github-delivery source merely to rediscover the checkpoint path.

Treat the emitted execution contract plus that persistent workflow-controller checkpoint as the normal-operation authority for helper paths, declared GitHub actions, source-discovery policy, pre-open output mode, initial PR state, and publication boundary.

After that successful workflow selection, supported Codex hook execution rejects direct `git push` and `gh pr create` with `create_pr_direct_write_forbidden`. This is an early execution guard, not the publication proof: the controller still requires the canonical planner lock and successful broker receipts.

Do not re-decide the route, direct-write policy, initial PR state, or mutation entrypoint from repository prose, historical PRs, tool availability, or later model preference. Do not reread or grep github-delivery implementation source during the happy path. Source inspection is diagnostic-only after a named helper or executable contract actually fails.

If the active higher-priority instruction stack genuinely requires a GitHub write path this workflow forbids, **fail closed once** and surface that instruction conflict. Do not debate precedence repeatedly, alternate between `gh` and github-delivery, or try one write path and then fall back to another.

## Workflow

1. **Resolve local context.** Identify the repository, current branch, default/development base, working-tree state, and commits that differ from the intended base.
2. **Lock scope before staging.** Separate the work the user asked to publish from unrelated pre-existing files or commits. Preserve unrelated work. Do not use `git add -A` as a default shortcut when the working tree contains mixed scope.
3. **Prepare a clean task branch.** Apply `references/git-workflow.md` for repository-convention branch/commit organization. If work is on the default branch, create a task branch. If unrelated local commits would leak into the PR, rebuild the task branch from the exact base and carry only the intended change. Never silently drop unrelated work.
4. **Validate the candidate.** Run focused tests/typecheck/build/repro appropriate to the changed code plus `git diff --check` when available. Confirm the base-to-head diff is non-empty and contains only intended work. Before publication, use the Git-workflow change summary to identify the logical change, intentionally untouched related surfaces, material concerns, and checks actually run.
5. **Produce hygiene evidence through the orchestrator.** Resolve `references/no-comments.md` and `references/simplify-pr.md` independently; do not mint checkpoint receipts directly and do not rediscover helper JSON shapes from source.
   - When no-comments runs, execute `node scripts/create-pr-hygiene.mjs prepare --root <repo-root> --repo OWNER/REPO --base <base-ref-or-sha> --head <head-sha> --scope <scope.json> --snapshot <outside-repo-snapshot>`. Give Comment Inspector exactly the generated `scope.json`. It may read nearby context but may classify only that immutable diff-added-line scope. Save its final structured `github-delivery/comment-review-result` verbatim as UTF-8 in the current run directory. Record SHA-256 from the exact received UTF-8 bytes at handoff, before using that file as input. Preserve both the original and the reported native context ID; never use a reconstructed or normalized copy.
   - Run `references/simplify-pr.md` and record one `<simplify.json>` pass object such as `{ "outcome": "clean", "method": "simplify-pass", "validationPassed": true }` after the pass succeeds.
   - Finalize with `node scripts/create-pr-hygiene.mjs finalize --root <repo-root> --repo OWNER/REPO --base <base-ref-or-sha> --head <head-sha> --scope <scope.json> --snapshot <outside-repo-snapshot> --result <comment-result.json> --original-digest sha256:<hex> --author-context <native-id> --inspector-context <native-id> --simplify <simplify.json> --output <hygiene.json>`. The helper checks scoped worktree bytes and the original's complete result; success discards the snapshot. A successful result with `snapshotCleanupPending` already has complete evidence; retry only `comment-review-guard.mjs discard --snapshot <outside-repo-snapshot>`, not finalization. If it reports `comment_review_guard_changed_restore_required`, follow the byte-guard restore rules before continuing.
   - For a disputed finding, preserve the original. Use [the independent adjudication procedure](no-comments.md#disputed-finding-provenance) and add `--resolution <adjudication.json> --adjudicator-context <native-id>` to the same finalization. Confirmed or unresolved findings remain blocking. If a fix changes the head, revalidate the candidate and restart hygiene with a fresh independent review. Legacy hygiene evidence without an original isn't accepted; regenerate it, don't hand-edit the checkpoint.
   - **Do not use caller-authored skip text as publication evidence.** A `skipped` hygiene result requires trusted user-intent provenance that is not currently supplied by the public hygiene CLI. Until such controller/host-owned provenance exists, an attempted no-comments or simplify skip fails closed and the actual pass must run before publication.
6. **Run compact pre-open and assemble explicit review evidence.** Pass the actual GitHub target branch, such as `main`, rather than the base commit SHA. A local tracking spelling such as `origin/main` resolves to the same target branch in the evidence; the SHA is resolved and bound separately. Run `node scripts/pre-open-gate.mjs OWNER/REPO <base> <head> --compact --checkpoint <workflow-checkpoint> --output <preopen-summary.json>`. The top-level `decision` plus exit code is authoritative. If it is already `ready`, continue. When blocked only on review evidence, use `remaining` and `evidenceRequirements` as the exact worklist.
   - Review every ID in `remaining.lenses` and `remaining.surfaces` against the exact files required for that ID. Preserve every deterministic probe as its own canonical structured probe-evidence record. One candidate-wide `bug: clean` or `security: clean` assertion is not authoritative and cannot stand in for the required rows.
   - Generate an incomplete, scope-populated report with `pre-open-review-evidence.mjs --summary <preopen-summary.json> --template --output <review-result.json>`. It sets no outcomes and creates no probe receipts. Derive probe records only from actually applied checks against the scoped files; keep the supporting observations or command output. Write one `<review-result.json>` with `schemaVersion: 2`, `kind: "github-delivery/pre-open-review-result"`, the exact `headSha`, and explicit `lenses` / `surfaces` maps. Every required ID gets its own structured row containing `status: "done"` or honest `n/a <why>`, the exact `headSha`, a bounded `method`, and `reviewedFiles` covering every file required by `evidenceRequirements` for that ID. Put the canonical required probe records under `probes`.
   - Run `node scripts/pre-open-review-evidence.mjs --summary <preopen-summary.json> --review <review-result.json> --output <preopen-evidence.json>`. The helper validates and assembles the explicit rows; legacy schema-v1 aggregate bug/security declarations fail as `pre_open_review_aggregate_not_authoritative` rather than being expanded into many completions.
   - Rerun `node scripts/pre-open-gate.mjs OWNER/REPO <base> <head> --compact --checkpoint <workflow-checkpoint> --evidence-file <preopen-evidence.json> --hygiene-file <hygiene.json>`. Continue only on top-level `decision=ready` and exit `0`. Full gate output is diagnostic-only when compact output or evidence validation itself fails.
7. **Check exact-head publication identity and optional branch issue candidate.** Before planning `create_pr`, prove whether an open PR already exists for the exact target repository + head identity + intended base. This is an identity check, not fuzzy title/body similarity. The `create_pr` lifecycle preflight independently repeats this live check immediately before execution. At this same read-only stage, apply the verified branch-derived closing-link rule above when the branch conventionally encodes one issue candidate; perform no issue-side mutation.
   - exactly one PR match → **reuse/report that PR**; do not create another;
   - multiple PR matches → fail closed and report every matching PR;
   - no PR match → continue.
   A PR on the same head branch but a different intended base is not a P0 duplicate; multi-base/port policy may govern it separately.
8. **Build one canonical publication plan.** Write only the planner inputs (repo, remote, branch, base, exact local/remote tips, title/body, idempotency key, checkpoint) to a temporary JSON file. Add `pushMode: "fast-forward"` only for a verified fast-forward to an existing remote branch; omit it to keep the default `force-with-lease` plan. If a branch-derived issue candidate passed the bounded verification above, the body already contains exactly one `Closes #N`; otherwise it contains no inferred closing link. Run `node scripts/create-pr-publication-plan.mjs --input <input> --output <plan>`. The initial `create_pr` is always draft; the planner locks the exact `push_code` + initial draft `create_pr` operation identities into the checkpoint. Plain “open/create a PR” never means ready-for-review. If the user explicitly requested ready-for-review, initial creation still stays draft and any later `change_draft_state` is a separate explicit operation after creation and verification.
For a new branch in your own direct GitHub fork, set `forkRepo` to the full
fork name, `remote` to its Git remote, `expectedRemoteTip` to `absent`, and
`reviewedBase` to the exact upstream base SHA from the gate. Keep `repo` as
the upstream and `branch` unqualified. Use the fork's canonical clone or SSH
URL for both fetch and push. The broker checks ownership, parent, write access
and upstream SHA before push and draft creation. If a same-repo plan failed
before any successful operation, the planner accepts `--replan --reason TEXT`
for this source correction only; preserve all original input fields.

9. **Execute the generated plan unchanged.** If creation fails or is interrupted, stop. Do not retry or edit the PR. A failed `body_mismatch` postcondition with `creation: created` means the POST URL and unique open PR agree. `existing` means the PR was observed before writing. Neither completes publication. Compare the returned number with `gh api repos/OWNER/REPO/pulls/NUMBER --method GET` and list all pages of pulls for the same head and base. Verify the actor, repositories, refs, head SHA, current base SHA against the reviewed base, draft, title, exact body and final marker. Report any difference, including appended attribution, for separate review. Missing or ambiguous evidence leaves creation unconfirmed. Only after proving no write occurred and resolving the blocker may an authorized operator resume the same locked plan. The controller records the completed push, does not replay it, and the broker rechecks the published head before creating the draft. A moved target base requires a fresh Pre-open review. Do not edit the checkpoint, the plan, or its authorizations by hand. Pass the generated plan unchanged to `scripts/github-mutate.mjs --request <plan> --execute --checkpoint <workflow-checkpoint> [--audit <file>]`. Do not hand-build equivalent publication requests and do not fall back to `git push`, `gh pr create`, or a mutating connector. The workflow cannot leave `OPEN_PR` until matching successful broker receipts exist for both locked operations. If the `create_pr` preflight returns `create_pr_existing`, stop publication and reuse the named PR.
10. **Verify publication.** Re-read the created or reused PR and confirm repository, base, head, title/body, draft state, and final branch head match the intended publication. Do not rewrite an existing PR body merely because it was reused unless the user’s requested workflow separately authorizes that update. Fail closed if the live body contains literal `\\n` / `\\t` escape sequences or collapsed markdown headings instead of real newlines; repair through `update_pr_body` rather than treating escaped markdown as successful publication.

## One new head after a verified push and pre-write divergence

Only the same-repository local workflow can use this path. Keep the old plan, checkpoint and audit intact. Require the same batch to show a successful verified push and a failed create with broker-issued `preWrite.phase=pre_write_diverged`. This seals the old plan. An error string from an older version, interrupted or reconciled push, unknown POST, existing PR or failed body verification cannot qualify. Stop and reconcile read-only in those cases.

1. Check the authenticated actor, repository, remote tip and all PR pages for the branch, including closed PRs. Any row or uncertainty requires a stop. Prepare a new local commit on the same branch descending from both the published tip and the current target tip. Review the entire new diff.
2. Run the bound workflow brief for the new SHA and repeat the normal validation, independent hygiene and pre-open steps above through OPEN_PR. Use that fresh checkpoint. Preserve the original repo, remote, branch, base, title and body. Set `expectedRemoteTip` to the prior published SHA, both `originalLocalTip` and `newTip` to the new SHA, and choose a new unique idempotency key. Omit pushMode so the broker uses its exact old-tip lease for compare-and-swap. The recovery guard forbids non-fast-forward updates even with a lease.
3. Run `node scripts/create-pr-publication-plan.mjs --input new-input.json --recover-from old-plan.json --output new-plan.json` once. This binds one successor without changing the old operation keys or receipts. Never use --replan here.
4. Run `node scripts/github-mutate.mjs --request new-plan.json --execute --checkpoint NEW_CHECKPOINT --audit new-audit.jsonl` once. The normal scoped authorization and draft requirements apply. The broker rechecks actor, refs, ancestry and empty paginated branch history before both writes. After interruption or failure, stop and reconcile read-only. No second successor or automatic retry is supported.

## Resource and retry accounting

At phase boundaries on a host with a readable Codex rollout, call
`delivery-controller.mjs usage <checkpoint> --codex-rollout <file> --turn <id> --compact`.
Take an initial sample at workflow start and a final sample before transitioning.
Only output-token increments between observed samples count toward the existing
workflow and phase limits; latest-request and cumulative (including cached) input
are reported separately. Unobserved usage is not a measured zero. Other hosts
can supply measured workflow and phase counts via `--workflow-tokens` and
`--phase-tokens`. If the host exposes no telemetry, the workflow can still run,
but do not invent counts. Record failed retries with `delivery-controller.mjs retry`
and repeated no-progress cycles with `cycle`. On interrupt, preserve the
checkpoint and recover the same brief; don't re-read policy to restart the loop.

## Hard boundaries

- Do not load `references/shared-rules.md` as mandatory context. Load the policy kernel and modules declared above.
- Do not mutate the installed `github-delivery` skill while debugging a target repository. Use read-only inspection or temporary probes outside the installed runtime.
- If trusted authority is required by the selected protection mode and unavailable, fail closed and report the exact missing authority capability/setup. Protection mode `off` does not require the Authority host or repository allowlist.
- **Never offer or perform a bypass** with bare `git push`, `gh pr create`, a mutating connector call, or another write path outside the `github-delivery` mutation boundary.
- Never treat a direct-write instruction conflict as permission to experiment with multiple write paths. Fail closed once and report the conflict.
- Do not invent issue linkage from arbitrary numbers. A branch-derived `Closes #N` is allowed only after the same-repository open-issue and scope-match verification above; do not add issue-side effects merely because another create-PR workflow supports them.
- Do not defeat exact-head duplicate prevention by changing the title/body, inventing another local branch name for the same remote head, or weakening repository identity.
- Do not reduce a compact evidence worklist by replacing required IDs with a candidate-wide aggregate declaration. Every required lens/surface remains independently represented and head/file bound.
- Do not manufacture hygiene opt-out evidence from a caller-controlled reason string.

## Done when

- exactly one PR exists for the intended local head/base publication;
- an already-existing exact-head/base PR was reused rather than duplicated when present;
- the PR contains no unrelated files or commits;
- current-head hygiene evidence came from the deterministic orchestration boundary and no caller-authored skip bypassed a required pass;
- the candidate diff passed the compact pre-open gate with top-level `decision=ready` using explicit complete semantic-ID/file coverage and required probes;
- any verified branch-derived issue candidate produced exactly one closing reference in the PR body, while an unverified/mismatched candidate produced none and no issue-side effects were invented;
- any remote branch/PR publication was performed from the canonical generated plan through the authorized mutation boundary;
- the resulting PR repository/base/head/draft state were verified; and
- no issue assignment, issue comment, or other issue-side mutation was invented.
