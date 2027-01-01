<!-- policy-modules:start -->
Policy modules:
- policy-kernel
- mutation
- evidence
- git
- ci
- reviews
- publication
- runtime-verification (when a project-local verify-* skill exists and the candidate changes observable runtime behavior or has material runtime risk)
- stacks (when stack topology is detected)
<!-- policy-modules:end -->

# Watch / babysit PR

**Trigger:** “babysit pr #N”, “watch pr #N”, “monitor CI and reviews on #N”, “keep an eye on this PR”.

## Goal

Persistently monitor published reviews, required CI and mergeability on an open PR. Apply fixes only when authorized by the routed mode and scope; in read-only mode, report the required action instead. **Green + mergeable is a CI/review milestone, not the full merge-ready bar** and not a stop while the PR stays open.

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

The locked successor `R-unified-wake-2027-01-01` replaces the standalone-first requirement of `R-watch-wake-gate-script-2026-07-31`. The combined command calls the same wake evaluator. Check the wake result before waiting and still acknowledge addressed owner feedback as required.

<!-- assertion: unified-wake-first -->
<!-- assertion: wake-blocks-idle -->
<!-- assertion: diagnose-missing-wake-detail -->

### Mandatory script (every wake)

```bash
node "<github-delivery>/scripts/ship-gate.mjs" OWNER/REPO N --workflow watch-pr --mutation-mode <routed-mode>
```

Use the routed mode (`read-only` or `autonomous`). Ship Gate evaluates feedback, threads, base health and checks against one head. Read `components.wake` and the namespaced `blockers[]`. Use `watch-wake-gate.mjs` only for missing details such as feedback keys or `addressedFeedbackPlan`, not as a second routine poll or a readiness override.

- **Wake blocked:** do not idle on CI or bots. Handle these blockers first:
  - `wake:trusted_human_feedback_needs_code` — inspect actionable feedback (including “half landed elsewhere, keep the rest”). Within authorized scope, rebase onto tip, drop duplicated work, keep leftovers, fix conflicts and push. Do **not** only post an ACK comment.
    **After pushing the fix, the `[GD] Addressed feedback` resolution record is REQUIRED to clear this blocker** — the gate only credits a human comment as addressed when a record references its exact comment key plus a commit that postdates it. A bare push leaves the comment `unaddressed` and the gate re-flags it on every wake (the PR #1068 loop). If the route permits publication, post the record (via `addressedFeedbackPlan` / `scripts/lib/addressed-feedback-dedup.mjs`) with the feedback keys and the fix commit. Otherwise report the outstanding record:

    Mandatory record format (one cumulative comment per PR):

    ```markdown
    [GD] Addressed feedback

    feedbacks:
    - issue_comment:<id>
    - review_comment:<id>

    commit: <fix-commit>

    <!-- gd:addressed-feedback head:<40-char-current-head-sha> -->
    ```

    Collect all items fixed by the same head first. Read `addressedFeedbackPlan` from the focused wake diagnostic (or `scripts/lib/addressed-feedback-dedup.mjs`): when it returns `edit` with a `commentId`, edit that one comment (it already carries the current head marker, or is the older-head/legacy comment to supersede); when it returns `post`, create exactly one. Never publish one top-level comment per feedback ID and never a second comment for a new head. When the feedback-key list is **more than 5** entries, collapse it into a `<details><summary>feedbacks:</summary>…</details>` block right below `commit:` (same pattern as the TLDR) so the top-level body stays short.

  - **ACK-only does not clear the gate** (script requires a later non-merge commit).
  - `wake:base_dirty_or_behind` — update from base and resolve conflicts on an authorized, owned head. On a foreign PR, surface the required owner action instead. Polling while conflicted is forbidden.

- **Ship Gate exit `0`:** automated checks permit waiting. Exit `1`: address known blockers (see pending-only CI below). Exit `2`: restore incomplete evidence before claiming readiness.
- Re-run Ship Gate after each push and on each wake. A clear wake component alone does not establish readiness.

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

These progress lines are **illegal** while the wake component is blocked (or while `mergeStateStatus` is DIRTY/CONFLICTING/BEHIND):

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

### Review priority

Inspect unresolved **inline** threads when `components.reviewThreads` reports a blocker or missing evidence. Use `review-threads.mjs` for details when needed.

## Loop

On **every** poll / wake (including the first):

1. Identify PR (`#N`, URL, or current branch) — resolve bare `#N` per shared rules. Checkout head if fixing.
2. Apply git safety (dirty tree / no force-push / fork-head unwritable → hard stop).
3. Run **Ship Gate** as above. Check draft/WIP, behind-base, stack/fork/queue flags and the current head.
4. Inspect the wake and thread results from that snapshot. Resolve owner feedback before waiting on bots or CI.
5. **Reviews first (mandatory):** triage per shared rules — **CODEOWNERS / owners / maintainers first**, then other humans, then bots.
   - Patch+push actionable items (narrow scope / drop work already on tip / rebase per owner note).
   - Human written replies → chat confirm. Inline replies in-thread. Resolve only allowed threads after verified fixes.
6. **Then** if behind/conflicted **or** wake-gate reports `base_dirty_or_behind`: update from base, resolve or ask, push — only when the PR is ours (shared **PR ownership boundary**); on a foreign PR, tell the owner to update from the latest base and do not push the base sync. Verify compile-against-tip. Prefer combining with review fixes in the **same** push. **Never** enter the 1–2 min poll loop while `DIRTY`/`CONFLICTING`.
7. **Then CI:** use `components.baseHealth.scopeRecommendation` for red checks. For `fix_in_pr`, fix branch-related failures. For `separate_follow_up`, report shared failures separately; they may still block merge. For `investigate`, stop until origin is established. Follow `GD-CI-003` and `GD-CI-004` for proven infrastructure failures. After a push, re-check stale approval and last push in the fresh Ship Gate result.
8. Security-offer / changelog nudge once if applicable.
9. Only if green + mergeable + **useful threads/comments quiet** on **current** SHA **and** Ship Gate exit `0`: report milestone **“CI/reviews quiet — still watching (not full merge-ready bar)”**. Do **not** post `[GD] Merge ready` from watch alone. If `explicitActions` includes `merge_pr`, run `scripts/merge-pr-driver.mjs` instead of keeping the green-and-watch loop; otherwise keep polling while open.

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
   - Hard blocker (permissions, fork-head unwritable, dirty unrelated tree, push rejected, flake budget exhausted, product decision, human reply needs confirmation, stack needs `references/stacked-prs.md` for trunk, merge-queue stuck with `merge_group` CI gap), or
   - User interrupts / asks to stop.

**Partial land on another branch:** if the owner says most of the fix already merged elsewhere and left this PR open for leftovers — rebase onto current base, remove duplicated changes, implement/keep only the remaining delta, push, re-run Ship Gate. Acknowledging in a comment without that rebase is a failed watch turn.

## Cadence

- **Open actionable reviews:** act immediately; do not burn the poll interval “waiting for CI” or “waiting for CodeRabbit.”
- Only pending required CI remains, with no unknowns and a clear wake component: use `node "<github-delivery>/scripts/ci-wait.mjs" OWNER/REPO N --workflow watch-pr --mutation-mode <routed-mode>`. It starts unknown check timing at the canonical 5-minute estimate, polls every 30 seconds, and learns per-repository/check timing from successful completed runs. Five minutes is not a timeout. Do not add a fixed poll-count, total-wait cap, or runner-specific duration assumption around the driver.
- **Never idle a doomed CI run:** if a bot review (CodeRabbit/Codex) is still in progress, or an actionable human thread is open, **finish bot triage and patch/push before settling into the CI poll** — otherwise the run you are waiting on is invalidated by the fix push and restarts from zero. If a bot review lands **during** a CI wait and raises findings on this diff: stop waiting, fix + push, and begin the CI wait again on the new SHA.
- **Docs-only pushes:** when the current head is docs/markdown-only, required CI that would not exercise it adds no signal — confirm the head’s checks are green once and do not hold the poll open for legs that cannot run on it.
- Before dense multi-PR / watch polls: check Composio `GITHUB_GET_GRAPHQL_RATE_LIMIT` (or `gh api rate_limit` / GraphQL `rateLimit`).
- CI green, PR still open: report `automated gates currently green — still watching`, then keep polling (~1–2 minutes) for new reviews/conflicts. Do not present green as a terminal readiness claim.
- Waiting must remain visible: `ci-wait.mjs` reports the pending reason, evidence-backed longest-running current check, learned/default estimate, and next verification. Do not wrap it in an extra raw `sleep` / `Start-Sleep`; pending CI verification stays on the canonical 30-second cadence. A single blocking sleep that spans the expected remaining CI wait is forbidden.
- On any change (new SHA, check flip, **new comment**): refresh Ship Gate; **re-run reviews-first**.
- Heartbeat only when wake gate is clear **and** status changed — never a wait line that skips owner triage. Countdown output during an explicitly announced stability check is allowed.

## Done when

- Terminal: merged/closed reported, **or**
- Blocker reported with clear next human action, **or**
- User stopped the watch

Never treat a single green snapshot as the end of babysitting while the PR is still open.
Never equate a watch milestone with merge-ready unless `fix-pr-bots` / `full-review-pr` already completed the full bar this session.
Never report “waiting for CI/CodeRabbit” while unresolved owner/CODEOWNER/top-level trusted-human comments remain.
