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

# Watch / babysit PR

**Trigger:** “babysit pr #N”, “watch pr #N”, “monitor CI and reviews on #N”, “keep an eye on this PR”.

## Goal

Persistently monitor an open PR: new **published** review feedback, required CI, mergeability/conflicts. Fix what is safe to auto-fix. **Green + mergeable is a CI/review milestone, not the full merge-ready bar** — and not a stop — while the PR stays open.

If the user asked only for **merge-ready**, use `fix-pr-bots` instead (runs until merge-ready, then stops).

Do **not** merge unless they also asked to merge.

When the routed `explicitActions` include `merge_pr` (autonomous watch-and-merge), hand off only after ship-gate is `ready` on the current head:

```bash
node "<github-delivery>/scripts/merge-pr-driver.mjs" OWNER/REPO N --mode autonomous --settle --execute
```

Never a generic `merge_pr` mutation document. Attach `pr` to every `push_code` request in this run so a PR session can start on the first Hello. Treat `policy:github_merge_state_unknown` / GitHub `UNKNOWN` as wait, not ready. Stop on a human reply that needs exact-text confirmation, a native stack, or an expired PR session / Hello denial.

Attended `watch PR #N and merge it` still uses prepare-and-merge, not this loop.

## Relation to other workflows

| Intent | Workflow |
|---|---|
| Keep fixing until merge-ready (then stop) | `fix-pr-bots` — **no** early exit on round/time caps |
| Read-only snapshot | `status` |
| Keep watching after green until merged/closed | **this file** |

## Targets

- Default: one PR.
- When watching several PRs, give a PR its own subagent when its watch loop needs active fixing; PRs that only wait on CI or reviews can stay in the parent.

## Hard ordering (do not invert)

**Reviews → then base update if needed → then CI/bots.** Never the reverse.

### Mandatory script (every wake)

```bash
node "<github-delivery>/scripts/watch-wake-gate.mjs" OWNER/REPO N
```

- **Exit `1` / `canWait: false`:** you are **forbidden** to say you are waiting on CI, `windows-latest`, CodeRabbit, or Codex. Act on `blockers[]`:
  - `trusted_human_comment_needs_code` — owner/member said something actionable (including “half landed elsewhere, keep the rest”): **rebase onto tip, drop duplicated work, keep leftovers, fix conflicts, push**. Do **not** only post an ACK comment.
    **After pushing the fix, the `[GD] Addressed feedback` resolution record is REQUIRED to clear this blocker** — the gate only credits a human comment as addressed when a record references its exact comment key plus a commit that postdates it. A bare push leaves the comment `unaddressed` and the gate re-flags it on every wake (the PR #1068 loop). Post the record (via `addressedFeedbackPlan` / `scripts/lib/addressed-feedback-dedup.mjs`) with the feedback keys and the fix commit:
  - `base_dirty_or_behind` — `DIRTY` / `CONFLICTING` / `BEHIND`: update from base and resolve **now** — only when the PR is ours (shared **PR ownership boundary**); on a foreign PR, surface the required owner action instead of pushing. Polling while conflicted is forbidden.
    Mandatory record format (one cumulative comment per PR):

    ```markdown
    [GD] Addressed feedback

    feedbacks:
    - issue_comment:<id>
    - review_comment:<id>

    commit: <fix-commit>

    <!-- gd:addressed-feedback head:<40-char-current-head-sha> -->
    ```

    Collect all items fixed by the same head first. Read `addressedFeedbackPlan` from this script's output (or `scripts/lib/addressed-feedback-dedup.mjs`): when it returns `edit` with a `commentId`, edit that one comment (it already carries the current head marker, or is the older-head/legacy comment to supersede); when it returns `post`, create exactly one. Never publish one top-level comment per feedback ID and never a second comment for a new head. When the feedback-key list is **more than 5** entries, collapse it into a `<details><summary>feedbacks:</summary>…</details>` block right below `commit:` (same pattern as the TLDR) so the top-level body stays short.

  - **ACK-only does not clear the gate** (script requires a later non-merge commit).

- **Exit `0`:** CI/bot wait is allowed.
- Re-run this script after every push and before every progress heartbeat.

This exists because prose “reviews first” was ignored, and ACK-without-fix was gamed. **The exit code is the rule.**

<!-- assertion-anchors -->
<!-- assertion: wake-gate -->
<!-- assertion: exit-1-no-wait -->
<!-- assertion: addressed-owner-feedback-ack -->
<!-- assertion: ack-not-enough -->
<!-- assertion: dirty-blocks-wait -->
<!-- assertion: must-rebase-leftovers -->
<!-- assertion: watch-wake-gate-mjs -->
<!-- /assertion-anchors -->

### Forbidden (instant fail)

These progress lines are **illegal** while the wake-gate exits `1` (or while `mergeStateStatus` is DIRTY/CONFLICTING/BEHIND):

- “up to date with `dev`; waiting on CI / windows-latest”
- “waiting on CodeRabbit / Codex”
- “tip is current; polling until green”
- “acknowledged owner feedback; leaving open; keeping an eye out” **without** a follow-up fix commit / conflict resolution
- “DIRTY / conflicting — expected; still watching” — conflicts are work, not a spectator sport

Owner “left open because leftover work remains”

<!-- assertion-anchors -->
<!-- assertion: illegal-wait-line -->
<!-- assertion: owner-toplevel-required -->
<!-- assertion: coderabbit-lower-priority -->
<!-- assertion: not-only-merge-dev -->
<!-- assertion: owners-first -->
<!-- assertion: reviews-before-ci -->
<!-- assertion: no-idle-on-ci -->
<!-- /assertion-anchors -->

 means **do the leftover work on tip** (or hard-block to the user with why you can’t), not acknowledge and poll.

### Wake gate checklist

1. Run `watch-wake-gate.mjs` — if exit `1`, handle blockers; stop.
2. Also list unresolved **inline** threads (`review-threads.mjs`).
3. Only if human/owner queue is clear: tip-update if behind, then CI classify/fix/wait, then bot triage.

CodeRabbit/Codex pending is **lower priority** than an open owner comment.

## Loop

On **every** poll / wake (including the first):

1. Identify PR (`#N`, URL, or current branch) — resolve bare `#N` per shared rules. Checkout head if fixing.
2. Apply git safety (dirty tree / no force-push / fork-head unwritable → hard stop).
3. Snapshot + **run `scripts/watch-wake-gate.mjs`** (exit `1` → handle owner blockers; do not idle). Also: draft/WIP, behind-base, required CI, `review-threads.mjs`, stack/fork/queue flags.
4. Run **Wake gate** path above. Fail → handle reviews; do not idle.
5. **Reviews first (mandatory):** triage per shared rules — **CODEOWNERS / owners / maintainers first**, then other humans, then bots.
   - Patch+push actionable items (narrow scope / drop work already on tip / rebase per owner note).
   - Human written replies → chat confirm. Inline replies in-thread. Resolve only allowed threads after verified fixes.
6. **Then** if behind/conflicted **or** wake-gate reports `base_dirty_or_behind`: update from base, resolve or ask, push — only when the PR is ours (shared **PR ownership boundary**); on a foreign PR, tell the owner to update from the latest base and do not push the base sync. Verify compile-against-tip. Prefer combining with review fixes in the **same** push. **Never** enter the 1–2 min poll loop while `DIRTY`/`CONFLICTING`.
7. **Then CI:** classify branch vs flake. Fix branch-related **and** pre-existing/“unrelated” required failures (minimal patch); rerun flakes (max 3 / SHA); stop on exhausted infra failures. After push: re-check stale-approval / last-push via `pr-policy-gate`.
8. Security-offer / changelog nudge once if applicable.
9. Only if green + mergeable + **useful threads/comments quiet** on **current** SHA **and** wake-gate exit `0`: report milestone **“CI/reviews quiet — still watching (not full merge-ready bar)”**. Do **not** post `[GD] Merge ready` from watch alone. If `explicitActions` includes `merge_pr`, run `scripts/merge-pr-driver.mjs` instead of keeping the green-and-watch loop; otherwise keep polling while open.

<!-- assertion-anchors -->
<!-- assertion: no-merge-ready-from-watch-alone -->
<!-- assertion: watch-milestone-not-merge-ready -->
<!-- assertion: keep-watching -->
<!-- assertion: queued-not-merged -->
<!-- assertion: merge-group-warn -->
<!-- /assertion-anchors -->

 If auto-merge **or merge-queue** queued: watch until **actually merged**.
10. Stop only when:
   - PR **merged** or **closed**, or
   - Hard blocker (permissions, fork-head unwritable, dirty unrelated tree, push rejected, flake budget exhausted, product decision, human reply needs confirmation, stack needs `manage-stacked-prs` for trunk, merge-queue stuck with `merge_group` CI gap), or
   - User interrupts / asks to stop.

**Partial land on another branch:** if the owner says most of the fix already merged elsewhere and left this PR open for leftovers — rebase onto current base, remove duplicated changes, implement/keep only the remaining delta, push, re-run wake-gate. Acknowledging in a comment without that rebase is a failed watch turn.

## Cadence

- **Open actionable reviews:** act immediately; do not burn the poll interval “waiting for CI” or “waiting for CodeRabbit.”
- CI pending **and** wake gate clear: use `node "<github-delivery>/scripts/ci-wait.mjs" OWNER/REPO N --workflow watch-pr`. It starts unknown check timing at the canonical 5-minute estimate, polls every 30 seconds, and learns per-repository/check timing from successful completed runs. Five minutes is not a timeout. Do not add a fixed poll-count, total-wait cap, or runner-specific duration assumption around the driver.
- **Never idle a doomed CI run:** if a bot review (CodeRabbit/Codex) is still in progress, or an actionable human thread is open, **finish bot triage and patch/push before settling into the CI poll** — otherwise the run you are waiting on is invalidated by the fix push and restarts from zero. If a bot review lands **during** a CI wait and raises findings on this diff: stop waiting, fix + push, and begin the CI wait again on the new SHA.
- **Docs-only pushes:** when the current head is docs/markdown-only, required CI that would not exercise it adds no signal — confirm the head’s checks are green once and do not hold the poll open for legs that cannot run on it.
- Before dense multi-PR / watch polls: check Composio `GITHUB_GET_GRAPHQL_RATE_LIMIT` (or `gh api rate_limit` / GraphQL `rateLimit`).
- CI green, PR still open: report `automated gates currently green — still watching`, then keep polling (~1–2 minutes) for new reviews/conflicts. Do not present green as a terminal readiness claim.
- Waiting must remain visible: `ci-wait.mjs` reports the pending reason, evidence-backed longest-running current check, learned/default estimate, and next verification. Do not wrap it in an extra raw `sleep` / `Start-Sleep`; pending CI verification stays on the canonical 30-second cadence. A single blocking sleep that spans the expected remaining CI wait is forbidden.
- On any change (new SHA, check flip, **new comment**): reset to wake gate; **re-run reviews-first**.
- Heartbeat only when wake gate is clear **and** status changed — never a wait line that skips owner triage. Countdown output during an explicitly announced stability check is allowed.

## Done when

- Terminal: merged/closed reported, **or**
- Blocker reported with clear next human action, **or**
- User stopped the watch

Never treat a single green snapshot as the end of babysitting while the PR is still open.
Never equate a watch milestone with merge-ready unless `fix-pr-bots` / `full-review-pr` already completed the full bar this session.
Never report “waiting for CI/CodeRabbit” while unresolved owner/CODEOWNER/top-level trusted-human comments remain.
