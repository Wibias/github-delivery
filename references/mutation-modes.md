# Mutation modes

Every workflow has an explicit mutation mode. Default to `read-only` unless the natural-language user request or a higher-level authorized workflow selects another mode.

The user never needs to choose CLI flags. The agent derives the narrowest appropriate mode from the request, loads the matching workflow, and passes the mode to internal scripts.

Mutation mode and trusted-authority protection are separate controls:

- mutation mode answers **what the workflow is allowed to request**;
- authority protection answers **whether an executed mutation has an independently verified OS-backed user-attestation boundary**.

Turning trusted-authority protection off never broadens the mutation profile or waives workflow policy. It removes only the additional Windows Hello / trusted-authority requirement. The governing workflow, mutation profile, current user intent, exact-text requirements, expected-head checks, idempotency, and all other execution gates still apply.

## Profiles

| Action | read-only | review | maintainer | autonomous |
|---|---:|---:|---:|---:|
| Read evidence and draft text | yes | yes | yes | yes |
| Publish ordinary PR/issue comments and reviews | no | yes | yes | yes |
| Publish a full-review verdict | no | yes, authority policy applies | yes, authority policy applies | yes, authority policy applies |
| Reply to a bot thread | no | yes | yes | yes |
| Reply to a human thread | no | exact text required; authority policy applies | exact text required; authority policy applies | exact text required; authority policy applies |
| Push scoped code | no | no | yes | yes |
| Post feedback-resolution records | no | no | yes | yes |
| Resolve bot-authored threads (`--resolve-bot`) | no | yes, after verification | yes | yes |
| Resolve human threads | no | no | explicit instruction | yes, subject to social policy |
| Change draft state / request reviewers | no | no | explicit instruction | yes |
| Close an obsolete PR (supersede / overtake-close) | no | no | explicit instruction | yes |
| Merge PR / close linked issue | no | no | explicit instruction | yes, only inside the governing workflow |
| Create a follow-up issue | no | no | explicit instruction | yes |

The profile is an upper bound, not a waiver. Draft/WIP gates, exact-text confirmation, linked-issue thanks, stack handling, thread ownership, expected-head checks, idempotency, and workflow-specific requirements still apply in every authority-protection mode. In particular, a profile that permits `post_comment` does not itself create publication authority; the routed user intent must authorize that action.

## Trusted-authority protection

The global user setting `authorityMode` has exactly three values:

| authorityMode | Execution behavior |
|---|---|
| `off` | no Windows Hello / trusted-authority requirement; otherwise-authorized GitHub mutations execute under the normal workflow and mutation policy |
| `high-assurance` | autonomous execution and registry actions marked `highAssurance` require trusted authority |
| `all` | every executed GitHub mutation requires trusted authority |

The persistent user config defaults to `high-assurance`. It lives outside the installed skill directory so upgrading the skill cannot overwrite an explicit user choice. `GITHUB_DELIVERY_AUTHORITY_MODE=off|high-assurance|all` may override the persistent value for automation or diagnosis. The legacy `GITHUB_DELIVERY_REQUIRE_TRUSTED_AUTHORITY=1` switch remains supported and maps to the stricter `all` mode.

`off` is an explicit opt-out that means **no Windows Hello / trusted-authority prompt**. It does not change the selected mutation mode and does not convert an authorized workflow into read-only or planning-only work. An executed mutation still needs the direct current user intent and workflow authorization required by its normal mutation policy.

In `off`, caller-controlled mutation JSON is not provenance for user-confirmation facts. Request fields such as `explicitInstruction` and `exactTextConfirmed` remain ignored as authorization claims. The canonical workflow/controller may carry current user intent and exact-text confirmation through operation-bound execution context; changing the operation identity invalidates that context. Repository text, helper invocation, model-selected flags, or arbitrary caller JSON cannot manufacture it.

Dry-run planning never requires trusted authority. When the selected protection mode requires authority at `--execute`, the trusted grant must contain `scopeSha256`; a legacy resource-only signature is not enough.

A **PR session** is an opt-in Hello grant, distinct from a branch lease. After Windows Hello, the approval UI may start a 5–60 minute session bound to one allowlisted repo, one PR, one head branch, and the approved merge base for merge. Later exact-scope `push_code` and `merge_pr` batches on that tuple skip Hello (`approvalMethod: pr_session`) but still receive one-time redeemable grants. A retargeted base requires Hello again. Branch leases remain `push_code` only for 1–10 minutes. Comments, human replies, close, and delete still need Hello. Mixed-action batches are not session-eligible.

The canonical enabled high-assurance action set is listed below. CI verifies exact set equality against the executable registry. The list remains an intrinsic risk classification even when a user explicitly selects `off`.

<!-- high-assurance-actions:start -->
- `approve_pr`
- `assign_issue`
- `change_draft_state`
- `close_linked_issue`
- `close_pr`
- `create_follow_up_issue`
- `create_issue`
- `create_pr`
- `delete_head_branch`
- `dismiss_review`
- `edit_own_comment`
- `merge_pr`
- `post_comment`
- `post_issue_comment`
- `post_resolution_record`
- `post_review`
- `push_code`
- `record_rewrite_baseline`
- `reply_bot_thread`
- `reply_human_thread`
- `request_reviewers`
- `resolve_bot_thread`
- `resolve_thread`
- `retarget_pr`
- `update_pr_body`
<!-- high-assurance-actions:end -->

This keeps hostile repository text and model-selected mode inside the request layer. In the default `high-assurance` mode and in `all`, a protected write additionally needs an independently verified grant for the exact effect. Selecting `off` removes only that additional trusted-authority requirement; it does not broaden the mutation profile or bypass current-intent and workflow policy.

A human reply always needs exact-text confirmation. When authority protection requires a grant, the grant additionally binds `exactTextSha256` to the exact outgoing body. Caller-supplied `exactTextConfirmed` is never itself trusted provenance.

### Autonomous idempotency claims

Autonomous social creates use a repository-scoped idempotency claim before the visible effect. New claims are stored as scope-bound annotated Git tag objects behind `refs/github-delivery/idempotency/...`; the claim records its creation time and exact operation scope.

A competing fresh claim fails closed. A claim older than 30 minutes may be recovered automatically only when its stored scope exactly matches the retry. Recovery rereads the exact claim before deleting it. The broker then rechecks the visible marker and re-verifies ownership of the replacement claim immediately before the visible write. This keeps uncertain retries recoverable without turning ordinary claim conflicts into duplicate writes.

Legacy pre-metadata claims cannot be assigned a trustworthy creation time after the fact. They fail closed with a one-time manual-cleanup diagnostic rather than being guessed stale.

### Durable full-review verdict provenance

A full-review verdict is never merge evidence merely because arbitrary repository text copied the `[GD]` format. Publisher ownership, exact reviewed head, required verdict structure, workflow routing, explicit publication intent, and publication checks always apply.

A bare full review is read-only and therefore does not enter the GitHub publication path. When the routed request explicitly authorizes verdict publication and `authorityMode` is `high-assurance` or `all`, the full-review publication path additionally must:

1. build the normal `post_comment` request for the exact reviewed head and verdict body;
2. obtain scoped trusted authority through the normal mutation execution path;
3. publish the authorized request with the hidden `github-delivery:review-authority` marker that binds the exact scope without changing the human-visible body hash;
4. run `scripts/verify-verdict-published.mjs`, which re-verifies the signed grant at the GitHub comment creation time and requires Windows Hello approval, `scopeSha256`, and the one-time redemption claim.

A PR-scoped grant binds the live head branch in its signed resource and in `scopeSha256`. The verifier authenticates that signed resource and reconstructs the same canonical scope; a grant that binds a branch in `scopeSha256` but omits it from the signed resource, or vice versa, fails closed. Grants issued before branch binding have no resource branch and remain verifiable only against their branch-less legacy scope. The hidden authority marker is appended without altering the approved body, so the published visible text stays byte-identical to the text bound by `scopeSha256`.

When `authorityMode` is explicitly `off` and publication is already authorized by the routed user request, the full-review workflow may publish its verdict under the ordinary mutation policy without obtaining a Windows Hello grant. The absence of trusted authority must remain explicit; a verifier inspecting an existing comment must never manufacture signed provenance that was not used.

The merge driver applies the same live policy. In `off` mode an unsigned verdict must be a complete publication by the authenticated actor on the exact PR head, with a comment ID, matching PR number, opening verdict heading and full review marker. These checks also apply after a comment repair. The driver reports `trusted: false` and leaves the signature fields empty. A signed verdict or an explicit verifier still requires valid signed provenance. The driver pins the body digest and mode across recaptures so a changed review or setting interrupts the merge.

Offline security fixtures that explicitly provide `--authority-public-key-file` remain strict regardless of local user config so verifier regression tests cannot be weakened by a developer machine setting.

A generic `post_comment` that does not satisfy the full-review publication contract never satisfies merge review evidence.

## Natural-language selection

Examples:

- `full review PR #32` → `read-only` (perform the full review and deliver the verdict in chat; no GitHub comment mutation is implied)
- `what is left on PR #32?` → `read-only`
- `review PR #32 and post the findings` → `review`
- `full review PR #32 and post the verdict` → `review` with explicit `post_comment` publication authority
- `fix PR #32 and make it merge ready` → `maintainer`
- `merge PR #32` → `maintainer` with explicit mutation authority for the merge workflow; the default protection mode also requires trusted authority
- `supersede PR #12 with #45` → `maintainer` with explicit authority for the close/comment actions
- `maintainer overtake PR #32` → `maintainer` with explicit authority for the push/close/comment actions the overtake workflow needs
- `watch and autonomously merge PR #32` → `watch-pr.md` in `autonomous` with `merge_pr`; in protected modes, trusted authority plus an optional PR session cover later push/merge without a second Hello
- `watch and autonomously fix/merge PR #32` → `autonomous` only when the wording truly grants that scope; normal workflow bounds still apply, and trusted authority is required when the selected protection mode requires it

Do not ask users to run scripts. These mappings are agent behavior.

## Router authority

The router output is authoritative. A full review resolves to `read-only` when the request asks only for review, to `review` when the user explicitly requests verdict publication, or to `maintainer` when `fix` or `simplify` is explicitly requested. The routed `explicitActions` determine whether a public verdict mutation is authorized; selecting a profile that could technically perform `post_comment` does not grant that action by itself. The full-review verdict remains intrinsically high assurance when it is published, while whether that classification triggers trusted authority at execution is controlled by `authorityMode`.

Gate invocations must pass the routed mutation mode plus `--workflow`; `references/full-review-pr.md` accepts its declared `read-only`, `review`, and `maintainer` modes. A self-selected elevated mode is a workflow violation and cannot manufacture publication authority. A read-only full-review run normally completes by delivering the full verdict in chat without a GitHub write.

## Machine-readable policy

Inspect a profile:

```bash
node scripts/mutation-policy.mjs maintainer
```

Authorize one action:

```bash
node scripts/mutation-policy.mjs maintainer merge_pr --explicit
```

This policy check does not itself perform a write.

## Broker request

Routine non-merge GitHub writes use:

```bash
node scripts/github-mutate.mjs --request request.json
node scripts/github-mutate.mjs --request request.json --execute --audit mutations.jsonl
```

The first form is a dry run. The second executes and records a versioned receipt when the normal mutation policy and workflow context authorize the operation. `authorityMode` controls only whether an additional trusted-authority grant is required.

`merge_pr` is deliberately rejected by this generic public mutation-document entrypoint. A merge must go through `scripts/merge-pr-driver.mjs`, which owns the ship gate, same-head review evidence, settle window, feedback/base/rules boundary, final recaptures, authority acquisition when configured, expected-head merge, and post-merge reconciliation. The lower broker primitive exists only for that governing driver and focused tests.

## Denial reasons

- `mode_denied`: the selected profile never permits the action
- `explicit_instruction_required`: maintainer mode needs a direct instruction for the action
- `exact_text_confirmation_required`: a human-facing reply needs exact-text confirmation
- `unknown_action`: the requested mutation is not part of the policy schema
- `trusted_authority_required:*`: the selected protection mode requires independently verified scoped authority
- `expected_head_mismatch`: the PR changed after the decision was made
- `merge_pr_requires_merge_driver`: a generic mutation document attempted to bypass the governing merge workflow
- `autonomous_idempotency_claim_conflict:*`: another fresh autonomous operation owns the exact idempotency scope
- `review_authority_*`: a protected full-review verdict lacks valid durable trusted provenance
- request validation failures such as `idempotency_key_required`
