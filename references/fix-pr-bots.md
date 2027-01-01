<!-- policy-modules:start -->
Policy modules:
- policy-kernel
- mutation
- evidence
- git
- ci
- reviews
- publication
- stacks (when stack topology is detected)
<!-- policy-modules:end -->

# Fix PR bots → merge-ready

**Trigger:** “review my pr #N - fix coderabbit/codex…”, “make PR #N merge ready”, “babysit these PRs until merge ready”, bot-fix loops aimed at merge-ready (not watch-until-merged).

## Goal

Necessary/useful **human** (esp. owners/maintainers) + CodeRabbit/Codex comments addressed, **own bug + security review** done (same bar as create-PR / full-review), branch not behind/conflicted, CLI + required CI green, then a merge-ready summary — unless a draft/WIP/do-not-merge gate blocks it. Do **not** merge.

**Keep going until merge-ready** (or a hard blocker). Do **not** stop after an arbitrary round count or wall-clock budget.

The locked successor `R-ci-base-health-2027-01-01` replaces the automatic in-PR repair clause of `R-ci-fix-unrelated-required-2026-07-31`. Apply GD-CI-002. Verify the base is current, then compare the required failure on the exact head and base. Untouched files alone establish nothing. Fix a PR-only regression here. A reproduced base failure remains a blocker with a separate follow-up unless a stricter applicable project rule or user direction assigns it here. Investigate unknown origin before proceeding.

<!-- assertion: base-health-before-scope -->
<!-- assertion: shared-failure-remains-a-blocker -->
<!-- assertion: unknown-origin-needs-investigation -->

## Hygiene passes

Resolve the two passes independently:

1. Run `references/no-comments.md` before remaining bug/security/spec work unless no-comments is specifically opted out (`skip no-comments`, `without no-comments`, `keep source comments`, `don't strip comments`). A failed pass blocks merge-ready.
2. After correctness work, run `references/simplify-pr.md` unless simplify is specifically opted out (`without simplify`, `skip simplify`, `don't simplify`). Nothing worth simplifying is valid.
3. A no-comments opt-out skips only no-comments. A simplify opt-out skips only simplify.
4. If either pass changed the head, re-validate with both passes disabled.
5. Name skipped passes in the merge-ready summary.

## Targets

- Default: one PR (`#N`).
- If the user explicitly lists several **existing** PRs to babysit/make merge-ready: work each until merge-ready or hard-blocked. Report a per-PR table when done.
- **Several PRs:** each PR is independent work. Give a PR its own subagent when its fix loop is sizeable (CI iterations, multi-file fixes, several bot threads); handle quick ones in the parent. Run subagents in parallel and chunk if rate-limited.

## Steps

1. Identify PR(s), checkout head, note base/default branch, list **linked issues** (`closingIssuesReferences` / `Fixes #N`).
2. Apply **draft/WIP/do-not-merge** awareness (shared rules). Work may continue; **ask once** about converting draft→ready when the user wanted merge-ready (shared **Draft → ready**). Do not claim final merge-ready while gated.
3. **Behind base + compile against tip:** update from base if needed — only when the PR is ours (shared **PR ownership boundary**); on a foreign PR, tell the owner to update from the latest base and do not push the base sync. Run local compile/typecheck/focused tests against tip; push; wait for required CI on the new SHA. If tip broke the branch, fix or hard-block — never claim ready while stale or non-compiling.
4. Collect unresolved review threads via `scripts/review-threads.mjs` (owners/maintainers first, then other humans, then bots). Skip resolved/outdated.
5. **Bot-thread triage (mandatory before any resolve):**
   - For each unresolved bot thread, read the file path and diff hunk, then apply `references/review-finding-triage.md`. Record both Truth (`confirmed | false-positive | stale | unproven`) and Action (`must-fix | worth-fixing | decline | human-decision`) before mutating code.
   - `confirmed` is not synonymous with `must-fix`. Do not change code for taste-only alternatives, speculative refactors, unsupported hypothetical failures, or style already accepted/enforced by repository tooling. Material library/runtime/API claims must be checked against the actual shipped/pinned source or an executable probe when practical.
   - If the path is in this PR's changed files and the classified action is `must-fix`, the fix belongs **in this PR** unless you can prove a durable out-of-scope reason with code evidence.
   - **Forbidden deferrals:**

<!-- assertion-anchors -->
<!-- assertion: bot-fix-here-not-defer -->
<!-- assertion: no-merge-on-defer-only -->
<!-- assertion: resolve-after-verified-fix -->
<!-- /assertion-anchors -->

 "inherited/fabric file — fix in another PR", "rebase will pick it up later", "non-blocking nit — reply and resolve", or "consumer lives elsewhere" without proving the current PR does not own the file.
   - **Fix order:** classify → fix → push → verify (tests/CI as appropriate) → in-thread reply with commit/SHA + path evidence → only then `resolve_thread` when mutation mode allows it.
   - `[GD]` skip notes are only for verified false positives, stale findings, evidence-backed declines, durable won't-fix with reason, or true out-of-scope. They do **not** replace a fix for in-scope `must-fix` findings.
   - In `review` mutation mode: reply allowed; **bot-authored** threads you verified addressed may be resolved via `scripts/review-threads.mjs --resolve-bot`; human threads stay out of scope (need `maintainer` + explicit).
6. Triage and fix necessary/useful items (trusted humans first; verify bots). Use `references/review-finding-triage.md` for non-obvious review findings. For human declines needing a written reply: confirm exact text in chat first (shared social policy). Bot skip notes may use `[GD]` prefix.
7. Push fixes (git safety: no force-push; stop if rejected / dirty unrelated tree / **fork-head unwritable**

<!-- assertion-anchors -->
<!-- assertion: no-merge-ready -->
<!-- /assertion-anchors -->). After push: `pr-policy-gate.mjs` for stale-approval / last-push.
8. **Wait and recheck** — new useful comments or red required CI → fix/push again. Repeat until stable **or** a hard blocker (shared rules). No “3 rounds then quit.” Poll CI ~1 min; expect `windows-latest` ~12–15 min — do **not** sleep a fixed 20 min after CI started. **Doomed-run guard:** if a bot review (CodeRabbit/Codex) is still in progress, or an actionable human thread is open, finish triage and patch/push **before** settling into the CI poll; if a bot review lands during the wait with findings on this diff, stop waiting, fix + push, and restart the CI wait on the new SHA. **Full-review signal:** when a bot (e.g. `@coderabbit review`) answers that it "could not provide a complete incremental comparison" and is doing a **full review**, or when the bot was explicitly invoked and will re-scan the whole diff, do **not** sit on a `[GD] Fixed` reply-and-settle — the full re-scan is exactly what will re-surface everything that a stale head review missed. Kick off your **own** bug + security + spec re-review on the current head immediately (own reviews run first), so your findings exist before the bot's full-review output lands; the owner-facing verdict must then list bot findings that arrived **after** your own pass.

<!-- assertion-anchors -->
<!-- assertion: full-review-signal-own-pass-first -->
<!-- assertion: no-fixed-reply-settle-on-stale-head -->
<!-- assertion: bot-full-review-lands-fix-and-reenter -->
<!-- assertion: own-findings-before-bot-output -->
<!-- /assertion-anchors -->

9. Fix CLI / project / **required CI** failures on this head — including ones introduced elsewhere or outside this PR’s feature files (shared rules scope lock + CI classify). Classify CI: branch fix vs flake (shared rules; flake reruns still max 3 / SHA). Apply **Required checks + review gate** + policy gate (code-owner enforcement, merge queue).
10. **Own reviews (required — not optional):**
   - Subagent **preflight** (checkout PR head; stash only with user OK) — shared rules.
   - **Bug:** run **`references/bug-review.md`** (`bug-scope.mjs` → Bugbot when Cursor → complementary lenses). Never fake Bugbot on Claude/Codex; never auto deep multi-agent kits.
   - **Security:** run **`references/security-review.md`** (scope script + matrix). **Never** Cursor harness `security-review` / `review-security`.
   - **Spec + Standards + Code quality:** run or hand off `references/spec-standards-review.md` against PR base/merge-base. Keep Spec/Standards authority separate; surface the existing advisory design-quality/code-smell/type-evidence conclusions as `Code quality`. Fix necessary gaps; classify advisory actions through `references/review-finding-triage.md`.
   - **Blast radius:** use the existing `references/semantic-propagation-review.md` mapping. When material non-local risk remains after caller/representation tracing, apply `references/safety-invariant.md`; report local/non-local scope, affected concepts, confirmed/cleared risks, proof level, and any material `unproven` invariant. Do not create a duplicate blast-radius review engine.
   - Triage findings; fix what can/should land in this PR; skip 0.1% nits. Public request-changes / comments stay redacted for exploit detail. Changelog nudge when user-facing.
   - **Proactive contract verification (shared rules):** wiring trace, operator smoke, test-honesty, adversarial config, docs-vs-non-goals, input-shape/evidence semantics, hot-path scale/determinism, malformed-input robustness. Do not claim merge-ready when a flag/field is a no-op, a scanner misses real request shapes, tests overclaim behavior, or ingest/analytics code loads unbounded input.
11. Recheck human/bot threads (`review-threads.mjs`) + required CI after any review-driven pushes (loop again if needed). Apply **rate-limit backoff** (Composio `GITHUB_GET_GRAPHQL_RATE_LIMIT` → `gh api rate_limit`). If **stacked**, label ready-vs-parent vs trunk; trunk merge → `manage-stacked-prs`. If **in merge queue**, keep watching until merged (do not stop at queued).
12. Bot/human **inline** replies go in-thread (shared rules), never as duplicate top-level comments.
13. **Final evidence sweep** (shared rules + gate helpers). **Refuse merge-ready** while useful bot/human threads remain open, while any bot thread has only a defer/skip reply without verified fix or durable won't-fix, while protection/enforced CODEOWNERS/stale-approval/merge-queue blocks, while material blast-radius assumptions remain unproven without an explicit blocking disposition, or while own bug/security/spec findings that should block merge are unfixed. CI green alone is not enough.
14. **Thin settle** (`references/policy/ci.md`): after the sweep would allow ready, wait ~3–5 min quiet (~4 default; stretch once if bot in-progress), recheck threads + CI. Activity resets the clock. Cap at two settle windows, then post. Do **not** skip settle for merge-ready. **Docs-only fast path:** if the current head is docs/markdown-only, use the **~30–60s** settle in `references/policy/ci.md` instead of the default window — the CI legs that would not exercise the docs change add no signal. **Doomed-run abort:** if a bot review lands during the settle with findings on this diff (or an actionable human thread appears), stop waiting, fix + push, and re-enter the settle on the new head rather than burning the old window.

<!-- assertion-anchors -->
<!-- assertion: thin-settle -->
<!-- assertion: quiet-then-recheck -->
<!-- assertion: no-single-snapshot -->
<!-- /assertion-anchors -->

15. If truly ready after settle, post on the **PR** (idempotent

<!-- assertion-anchors -->
<!-- assertion: pr-merge-ready-comment -->
<!-- /assertion-anchors --> — edit prior merge-ready if one exists; fix malformed `\` escapes by edit). Use the **Merge ready** template in `references/comment-depth.md` — evidence for reviews, tip freshness, checks, residual. Not a yes/no stub.

16. **Notify linked issue(s)** (required when merge-ready is posted)

<!-- assertion-anchors -->
<!-- assertion: linked-issue-notify -->
<!-- /assertion-anchors -->: for each linked issue, one idempotent comment using the **Merge-ready notify** template in `comment-depth.md` (edit if a prior note exists — never a second/cut-off comment).

If there are no linked issues, skip and say so in chat.

If still draft/WIP/do-not-merge, open bot threads, or hard-blocked: **do not** post merge-ready (PR or issue); explain the blocker and keep going if clearable.

For monitoring **after** merge-ready while the PR stays open (new late comments), hand off to `watch-pr` if the user wants that.

## Done when

- Every targeted PR has a valid merge-ready PR comment **and** linked-issue notify (or a clear hard blocker — no false merge-ready)
- Useful human + bot threads handled (or declined with policy) before any merge-ready claim
- No bot thread resolved with only a defer-to-another-PR / fabric-rebase excuse for a file changed in this PR
- Own **bug + security + Spec/Standards + Code quality + blast-radius** review evidence completed; necessary findings fixed
- Branch not conflicted / not behind / **compiles against current tip** (when claiming ready)
- CLI + required CI green (when claiming ready)
- **Thin settle** completed (or two-window cap) before the merge-ready claim
- PR(s) **not** merged
