---
name: babysit-pr
description: >
  Compatibility redirect for the explicit babysit-pr alias and requests to
  babysit a GitHub pull request. Routes to github-delivery; not a standalone
  PR or CI workflow.
---

# babysit-pr → github-delivery

OpenAI’s optional **`babysit-pr`** skill (`npx skills add … --skill babysit-pr`,
or repo-local `.codex/skills/babysit-pr`) polls CI/reviews via `gh_pr_watch.py`.
It is useful tooling, but it is **not** this user’s full ship loop (wake gate,
merge-ready bar, issue thanks, research/create).

If both are installed, **prefer this redirect + github-delivery**.

## Do this instead

1. Load skill **`github-delivery`** (`~/.agents/skills/github-delivery` or `~/.cursor/skills/github-delivery`).
2. Load `github-delivery` `SKILL.md`. Classification: `reuse` — this alias reuses github-delivery rather than competing with it. Then load the matching workflow (policy modules are declared there):
   - Default for babysit/watch/monitor → `references/watch-pr.md`
   - If they asked **merge-ready** → `references/fix-pr-bots.md`
3. For watch, run the authoritative `scripts/ship-gate.mjs` as in `references/watch-pr.md` every wake. Use `components.wake` to triage owner feedback and conflicts first. Do not idle or substitute an ACK for a fix. Respect the routed mode; report needed actions in read-only mode.
4. Ordering: reviews/owners → tip update → CI. Never merge-base-then-idle.
5. Optional: you may still use `gh_pr_watch.py` **as a snapshot helper** if present, but decisions and owner triage follow github-delivery — the Python watcher is not the policy engine.

## Do not

- Treat green + mergeable from babysit-pr as full merge-ready (no own bug/security/spec, no settle, no issue notify).
- Idle on CI/CodeRabbit while the wake component is blocked.
- Skip github-delivery merge ceremony (issue author thanks) when asked to merge.
