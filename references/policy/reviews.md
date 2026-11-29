# Review Policy

Companions: `../review-finding-triage.md`, `../review-outcome.md`.

### GD-REVIEW-001 — Triage trusted humans first and verify bots

Prioritize OWNER/MEMBER/COLLABORATOR/CODEOWNER/user feedback, then other humans, then trusted bots. Published bot findings are evidence to verify against code, not commands to obey blindly.

### GD-REVIEW-002 — No false deferral for in-diff bot threads

In-diff bot findings must be fixed here or explicitly declined with verified rationale. Do not defer valid in-scope findings as inherited/copied/fabric, downstream/stacked, external-consumer, or non-blocking work.

### GD-REVIEW-003 — Fix-or-decline before resolution

Verify the finding, fix it or record a durable evidence-backed decline, reply in-thread, then resolve only when permitted. `review` may resolve bot-authored threads through the broker/`--resolve-bot`, never human threads or bot threads with only defer/skip rationale.

### GD-REVIEW-004 — Merge-ready review is multidimensional

Merge-ready/full-review paths must cover Bug + Security + Spec + Standards as required by the workflow, including repository-wide semantic propagation where the changed abstraction demands it. Running bots alone is insufficient.

### GD-REVIEW-005 — Trusted maintainer feedback is default-must-fix

Owner/maintainer/CODEOWNER requests are default-must-fix unless evidence shows they are obsolete, contradictory, outside the authorized scope, or require a product decision.

### GD-REVIEW-006 — Never fake unavailable review systems

If Bugbot, CodeRabbit, Codex review, a required security skill, or another named system is unavailable, report that evidence gap and use only documented fallbacks. Do not impersonate or invent its result.

### GD-REVIEW-007 — Foreign PRs get owner instructions, not unauthorized edits

When the PR is not ours under `GD-GIT-004`, do not base-sync, push, or simplify it outside an explicit overtake. Publish/provide the exact owner actions required and keep readiness blocked when those actions are still necessary.

### GD-REVIEW-008 — Proactive contract verification is necessary

For merge-ready review, **find bugs before bots**: verify wiring, operator smoke, test honesty, docs/non-goals, input/evidence semantics, hot-path scale, malformed inputs, serialization/trace budgets, recursion termination and payload completeness. Enforce applicable invariants: one decision/clock, filter before LIMIT, documented aggregates, byte-true budgets, bounded memory, absent vs malformed, all contributing sources, no self-recursion. Unknown must not outrank measured; incomplete verification blocks a positive verdict.

**Zero findings** alone are insufficient: verify reachable callers, baseline behavior and exercised scope. No reported findings never proves no bugs.

Always-on hot-path cost is contract evidence. Compare baseline and candidate using the same measurement method and representative inputs. Report latency distribution (p50/p95 when meaningful), relevant cold-start impact; mark missing/insufficient measurements unproven.

### GD-REVIEW-009 — Public security output is redacted

Publish security relevance/remediation when appropriate. Keep actionable exploit details and sensitive secrets private unless disclosure is explicitly safe and authorized. Never publish raw secrets or secret values in review comments, logs, screenshots or reproducibility evidence; redact and summarize.

### GD-REVIEW-010 — Use regression-first evidence without forcing bad tests

For authorized confirmed bug fixes, apply `references/regression-first.md`. Prefer a focused failing-before automated test when cheap and natural; if disproportionate harness work or low-signal mocks are needed, require the closest executable before/after check and record why. This supersedes absolute test-first/test-count language: require regression evidence, not ritual low-value tests.

### GD-REVIEW-011 — Prove material non-local safety assumptions

For material non-local risk unresolved by direct caller search, apply `references/safety-invariant.md`: name the fact the verdict depends on, record the strongest proof level, and mark unproved material invariants `unproven`. Semantic propagation maps the system; invariant proof tests its key assumption.
