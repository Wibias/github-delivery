---
name: babysit
description: >
  Compatibility redirect for the explicit babysit alias and requests to watch or
  monitor a GitHub PR or CI loop. Routes to github-delivery; not a standalone
  PR or CI workflow.
---

# Babysit → github-delivery

Cursor’s built-in `babysit` (`~/.cursor/skills-cursor/babysit`) is a thin
conflict/CI stub. It reinstalls when deleted. **Do not follow it** when this
personal skill or `github-delivery` is available.

## Do this instead

1. Load skill **`github-delivery`** (usually `~/.agents/skills/github-delivery` or `~/.cursor/skills/github-delivery`).
2. Load `github-delivery` `SKILL.md`. Classification: `reuse` — this alias reuses github-delivery rather than competing with it. Then load the matching workflow (policy modules are declared there):
   - Default for babysit/watch/monitor → `references/watch-pr.md`
   - If they asked **merge-ready** → `references/fix-pr-bots.md`
3. For watch, run the authoritative `scripts/ship-gate.mjs` as in `references/watch-pr.md` every wake. Use `components.wake` to triage owner feedback and conflicts first. Do not idle or substitute an ACK for a fix. Respect the routed mode; report needed actions in read-only mode.
4. Ordering: reviews/owners → tip update → CI. Never merge-`dev`-then-idle.

## Do not

- Follow only the built-in babysit steps (conflicts / CI / Bugbot stub).
- Say “up to date with dev; waiting on windows-latest and CodeRabbit” while the wake component is blocked.
