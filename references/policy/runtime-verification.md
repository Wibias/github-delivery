# Runtime Verification Policy

Apply this module only when a project-local verification skill exists and the candidate change affects observable runtime behavior or carries material runtime risk. The verifier is a project capability; GitHub Delivery consumes its evidence and does not generate or repair it during delivery.

### GD-RUNTIME-001 — Runtime evidence is exact-head and fail-closed
<!-- assertion: require-affected-feature -->
<!-- assertion: runtime-review-required -->
<!-- assertion: legacy-snapshot-blocks -->
<!-- assertion: refresh-both-endpoints -->
<!-- assertion: verify-local-gate-logs -->
<!-- assertion: no-authority-from-local-ci -->
<!-- assertion: reject-missing-proof -->
<!-- assertion: keep-gates-independent -->
<!-- assertion: bind-reviewed-base-and-action -->
<!-- assertion: recheck-on-publication -->

When this module applies, identify the project-local `.agents/skills/verify-*` owner and the affected feature-map entries. Run the covered real user-facing path after implementation and evaluate its receipt with:

```text
node scripts/runtime-verification-receipt.mjs --receipt <receipt.json> --repo OWNER/REPO --head <FULL_HEAD_SHA> --feature <feature> --check <required-id>
```

For repositories with `verification/factory.json`, pre-open and final ship gates independently union the committed base and head requirements for both sides of renames. They read local `<git-path factory-evidence>/<head>/candidate/run.json` and sibling `<feature>/receipt.json` with its hashed `execution.json`. The run must be verified. Both gates also check the matching `attempts/<run>/qa-brief.json` and `decision.json` digests, commit, stage and per-check observations. Set `GD_RUNTIME_EVIDENCE_ROOT` only to a trusted local evidence directory when using a separate checkout. Never read receipts from a pull request tree. A missing, failed, stale, incomplete or mismatched run blocks delivery even with local CI evidence. Recheck the frozen intake, reviewer separation, approved receipt hashes and each required gate log, including quality and cleanup. Capture a fresh snapshot at merge time. A legacy snapshot missing the two policy endpoints blocks even when its integrity seal is valid. Only an explicit pair of absent policies proves the repository has no opt-in. Re-run the project factory on the exact candidate before retrying. No deployment, remote waiver or merge authority is implied.

Match the integration base, the exact action for each frozen check and the blocking command definitions. Treat conflicting definitions for one ID as a policy change requiring review. An approved run applies only to its recorded base and head. Before pushing or creating a draft, check the original approval again. Renew a pre-open checkpoint if it predates the runtime decision or if its proof changed.

Interpret the classifier exactly:

- `pass_current`: positive runtime evidence for the named feature on the exact candidate HEAD;
- `stale`: historical evidence only; rerun the affected verification on current HEAD before a positive runtime claim;
- `fail`: the driven behavior is wrong; correct the candidate and rerun;
- `blocked`: required runtime coverage is incomplete; keep that gap visible and do not round it up to pass;
- `invalid`: restore valid evidence before using it for delivery decisions.

A later candidate HEAD invalidates earlier positive runtime evidence. Tests, type checks, builds, CI, and proactive contract verification remain separate evidence and are not replaced by a runtime receipt.

Do not activate this module merely because a verifier exists. Docs-only, type-only, or clearly internal behavior-preserving changes do not require runtime driving unless the diff creates material runtime risk. Observable CLI/API/UI behavior, persistence semantics, migrations, runtime bug fixes, or performance claims normally do.

If the repository lacks a usable verifier, do not synthesize one inside GitHub Delivery. Record the coverage gap or hand off verifier creation/repair to the owning verification-harness capability. A fresh verifier should receive the acceptance criteria, current HEAD, verifier path, and affected feature entries, not the implementation worker's transcript or confidence claims.
