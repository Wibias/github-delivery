<!-- policy-modules:start -->
Policy modules:
- policy-kernel
- evidence
- reviews
- publication
<!-- policy-modules:end -->

# Security review

**Trigger:** “security review”, “security review on pr #N”, “security review on these issues”, “/review-security”, or **yes** after a research security ask.

**Adversarial / red-team second pass:** only when the user **explicitly** asks (e.g. “adversarial pass”, “red team”, “red-team”, “second security pass”, “run garak/promptfoo”). **Never** start it on your own — not after Pass, not because `ai-agent-security` mentions red-teaming, not because AST10 flagged.

<!-- assertion-anchors -->
<!-- assertion: never-auto-adversarial -->
<!-- assertion: adversarial-only-if-user-asked -->
<!-- assertion: adversarialPassDefault-false -->
<!-- /assertion-anchors -->

## Goal

Run a **hardened, evidence-based** security review on the named **PR(s) and/or issue area(s)**. Prefer finding real exploitable issues over a shallow “LGTM.” Fix what can/should be fixed when a PR branch is in scope. When reviewing **issues**, post a **redacted** review on each issue and give the **full** findings (including abuse paths) **only in chat**.

Do **not** merge unless asked.

**Bar:** a security review that skips applicable surfaces or tools “because focused” is incomplete. Use **`scripts/security-scope.mjs`** (PR) + the coverage matrix; mark each required row `done` / `n/a (why)` — never silently omit.

## Targets

| User said | Target |
|---|---|
| PR #N / current branch | Checkout PR head (shared subagent preflight); review **branch changes vs PR base** |
| Issue(s) #N… (from research ask) | Review implicated code on latest development tip (+ open covering PR if any). Post on **each** issue when posting was requested |
| Open a PR for issue #N / pre-open branch | Review the **local branch diff** (base → head) via **`scripts/pre-open-gate.mjs`**; same mandatory method (scope → matrix → pass gate), but **no `gh pr` calls and no PR-head checkout** — the diff comes from the local git working tree |

## Public vs chat (mandatory)

Follow **GD-REVIEW-009** in `references/policy/reviews.md`. Private GHSA / advisory IDs: chat-only detail; public posts redacted.

**Chat (to the user):** full findings — severity, **confidence**, affected code, impact, abuse/repro path, fix, verification. Include completed **coverage matrix** + scope script output summary.

**GitHub:** short + scannable — **Security** template in `references/comment-depth.md` (decision, risk, findings or `none confirmed`, **3–4 substantive** summary sentences, residual, fixes). **Omit** exploit steps, payloads, bypass recipes, secret values. **Omit** scope-script dumps, method essays, and full coverage matrices on the public comment — those stay in chat.

Sensitive findings → short public “details shared privately” form + full table in chat. One idempotent comment per target.

## Mandatory method (do not skip)

Run in order. Skip a step only with an explicit `n/a` reason (tool missing, surface absent).

### 0. Scope script (required for PRs)

```bash
node "<github-delivery>/scripts/security-scope.mjs" OWNER/REPO N
```

- Cover every `requiredSurfaces[]` row in the chat matrix.
- Every id in `requiredProbes[]` names a **probe block below** (credential-transport / secrets-scan / removed-controls) — walk each one against the diff.
- If `requireAiAgentSecurity: true` → **must** load skill **`ai-agent-security`** and review those paths (defensive app/agent review — **not** a red-team suite).
- If `requireAgenticSkillsTop10: true` → **must** load **`references/agentic-skills-top10.md`** + **`ai-agent-security`** (MCP/tool refs) and cover AST01–AST10 for skill/MCP install paths.
- If `requireDepsAudit: true` → run a package-manager audit as a **lead** (`bun audit` / `pnpm audit` / `npm audit` / `cargo audit` per `packageManager`). Do not invent CVEs; cite command output.
- If `removedControlLeads` is non-empty → treat those deleted lines as **leads**; prove the control still exists elsewhere or file a finding.

<!-- probe: removed-controls -->
- `adversarialPassDefault` is always `false` — ignore any temptation to “also red-team.”
- Follow `instructions[]` from the JSON.

<!-- assertion-anchors -->
<!-- assertion: security-scope-mjs -->
<!-- assertion: required-surfaces -->
<!-- assertion: ai-agent-when-flagged -->
<!-- assertion: ast01-ast10-matrix -->
<!-- assertion: load-agentic-skills-top10-md -->
<!-- assertion: load-ai-agent-security -->
<!-- assertion: require-agentic-skills-top10 -->
<!-- assertion: confidence-in-instructions -->
<!-- assertion: removed-controls-leads -->
<!-- /assertion-anchors -->

Issue-only (no PR): derive surfaces manually from implicated paths using the same categories; still apply AI/deps/IaC/crypto/AST10 rules when those paths match; still scan for removed controls in the tip/PR diff when available.

### 1. In-session security pass (required for PR diffs)

**HARD RULE — never use the Cursor harness security agent.** Do **not** launch Task `subagent_type: "security-review"`, skill **`review-security`**, or any other built-in “Security Review” harness stub. Those are shallow and steal the prompt from this workflow. Security for github-delivery is **this file** only.

<!-- assertion-anchors -->
<!-- assertion: never-harness-security-review -->
<!-- assertion: use-github-delivery-security-review-md -->
<!-- assertion: bugbot-ok-security-not-harness -->
<!-- /assertion-anchors -->

1. Checkout PR head (shared **Subagent preflight** — checkout rules still apply; bugbot may use them separately).
2. Review **branch changes vs PR base** in this session (parent), **or** one **general-purpose** subagent whose prompt says: follow `github-delivery` `references/security-review.md` and the workflow's declared policy modules for this PR — **never** `subagent_type: "security-review"`.
3. Load personal skill **`security-review`** (category checklist / `<security-review>/references/security-checks.md`) when available — that is a knowledge skill, not the Cursor harness launcher.
4. If scope says `requireAiAgentSecurity`: load **`ai-agent-security`** and apply its decision tree to touched LLM/tool/MCP/RAG paths (**defensive** controls only).
5. If scope says `requireAgenticSkillsTop10`: also load **`references/agentic-skills-top10.md`** and complete the AST01–AST10 matrix for skill/MCP install files.
6. If a helper subagent fails: retry once with the same github-delivery brief. If still failing → finish the matrix manually in-session; say the helper failed.

The locked successor `R-security-owner-2027-01-01` updates the mandatory-helper clause of `R-security-coverage-matrix-2026-07-31`. The primary reviewer can own the full review. Both routes require the same matrix, secret checks and credential-destination evidence.

<!-- assertion: security-review-owner-or-helper -->
<!-- assertion: full-matrix-in-either-mode -->

### 1b. Adversarial / red-team second pass (**explicit user ask only**)

**Default: skip. Hardcoded never-on-own.**

Do **not** launch a second attack-oriented pass unless this session’s user text clearly asks for it (examples: “adversarial pass”, “red team this”, “run garak”, “promptfoo red-team”, “second security pass”).

When (and only when) asked:

1. Say you are running the **optional** adversarial pass (not part of the normal Pass gate unless they said it blocks ship).
2. Use `ai-agent-security` red-team refs (`llm-red-teaming.md`) / tools if available; keep scope to the same PR/issue targets.
3. Authorized systems only; no probing third-party production you do not own.
4. Fold results into chat with confidence labels; public posts still redacted.

If not asked: do not offer unprompted, do not “also run” after Pass, do not treat AST10 or `ai-agent-security` as permission to red-team.

### 2. Secrets scan (required when checkout exists)

<!-- probe: secrets-scan -->

- Run secrets scan on the repo / changed paths when possible (`python …/security-review/scripts/scan_secrets.py <path>` or equivalent).
- Treat hits as **leads**; never print full secret values.
- If unavailable: say so and manually inspect the diff for keys/tokens/`.env`.

### 3. Static leads + deps audit

- **Semgrep** on changed paths when available.
- **CodeQL** when dataflow/taint matters and the repo has it.
- **Deps audit** when `requireDepsAudit` (scope script) — leads only.
- Missing tool → `n/a (not installed)` — still do the manual category pass.

### 4. Coverage matrix (required in chat)

Fill every **scope-required** surface plus any you touched. Each row: `done` + evidence one-liner, or `n/a` + why.

| Surface | What to prove |
|---|---|
| **Authn** | Identity establishment; fail-open defaults; session/token handling |
| **Authz** | Server-side enforcement; object/tenant boundaries; privilege escalation |
| **Injection** | User input → query/template/shell/HTML/path |
| **SSRF / outbound** | Destination policy; private/metadata ranges; redirects |
| **Secrets / config** | No secrets in client/logs/commits; env naming; key split |
| **Uploads / files** | Type/size/path traversal; storage ACLs |
| **Webhooks / payments** | Signature verification; replay; test vs live |
| **CI / GitHub Actions** | `pull_request_target`, fork checkout, broad tokens, agent prompt-injection |
| **Supply chain** | Lockfile/deps; audit leads when manifests change |
| **Logging / privacy** | PII/secrets in logs; error leakage |
| **AI / agent / MCP** | Prompt injection, tool poisoning, excessive agency (`ai-agent-security`) — defensive |
| **Agentic skills supply chain** | AST01–AST10 via `references/agentic-skills-top10.md` when skill/MCP install paths change |
| **Credential destinations / providers** | Custom destinations preserved; routing authorization; **credential-bearing outbound URLs must be HTTPS-only** — a provider config that accepts `http://` `baseUrl` while the adapter attaches OAuth/API-key `Authorization` headers leaks the token in cleartext (CWE-319); check the baseUrl validator and every adapter that builds requests from `provider.baseUrl` (shared validator must not be the lenient `http(s)` kind for token-bearing providers) |
| **Crypto / session** | Hashing/JWT/`alg=none`/key handling; cookie `HttpOnly`/`Secure`/`SameSite`; TLS/cert footguns in touched code |
| **Business logic** | Step skipping, TOCTOU/races, entitlement/workflow bypass, multi-tenant scoping across steps |
| **Removed controls** | Diff deletions of auth/validation/sanitize/middleware — control still enforced or finding filed |
| **IaC / Docker** | Dockerfile/compose/K8s/Terraform: privileged containers, secrets in images, open ports, overly broad IAM/RBAC |
| **Variant analysis** | After any confirmed bug, search for the same pattern nearby |

<!-- probe: credential-transport -->

**Cannot claim “no security issues”** unless every **required** row is `done` or honestly `n/a`. Residual risk must be listed.

<!-- assertion-anchors -->
<!-- assertion: coverage-matrix-required -->
<!-- assertion: no-shallow-pass -->
<!-- assertion: subagent-required -->
<!-- assertion: provider-credential-destination -->
<!-- assertion: secrets-scan -->
<!-- assertion: iac-docker-surface -->
<!-- assertion: crypto-session-when-flagged -->
<!-- /assertion-anchors -->

### 5. Validate findings (confidence + Do-Not-Flag)

Research surrounding code before reporting. Diff-scoped report; codebase-deep verification.

#### Confidence (required label on every lead)

| Level | Criteria | Action |
|---|---|---|
| **HIGH** | Vulnerable pattern + attacker-controlled input (or missing control) **confirmed** via dataflow / call path | **Confirmed findings** with severity |
| **MEDIUM** | Vulnerable pattern present; input source, auth boundary, or exploitability unclear | **Needs verification** only — never Critical/High in Confirmed |
| **LOW** | Theoretical, style, or defense-in-depth with no realistic path | Do **not** list as a finding; optional one-line residual |

Severity (Critical/High/Medium/Low/Info) and confidence are independent. A High-severity *hypothesis* with MEDIUM confidence stays under Needs verification.

<!-- assertion-anchors -->
<!-- assertion: confidence-medium-needs-verification -->
<!-- assertion: no-confirmed-without-high -->
<!-- assertion: do-not-flag-low -->
<!-- /assertion-anchors -->

#### Do Not Flag

- Test-only / fixture / docs / commented-out / dead code (unless the ask is test-security).
- Patterns fed only by **constants** or **server-controlled** config (env, deploy settings, hardcoded allowlists) — unless that config is attacker-influenced (e.g. user-supplied URL stored then fetched).
- Framework-default mitigations without an escape hatch (e.g. React text nodes, ORM parameterized APIs). Flag the escape: `dangerouslySetInnerHTML`, `mark_safe`, `.raw()` / string-built SQL, `v-html`, shell/`exec` with user input.
- Missing security headers / verbose errors as Confirmed High — residual or Low/Info only unless they enable a concrete exploit in this diff.
- CVE names without an audit command / advisory evidence.

**Auth-gated ≠ skip authz:** paths that require login are still in scope for **IDOR / privilege escalation / tenant escape**. Only avoid claiming *unauthenticated* impact when auth is required.

#### Server-controlled (usually not attacker input)

Env vars, process config, build-time constants, operator-only admin config files — not request params/body/headers/URL/path, uploaded files, webhook payloads, or LLM/tool arguments from users.

#### Gate 0 — impact bar before any Confirmed finding

Every lead must pass all three before it can be Confirmed (else Needs
verification / residual):

1. **What can the attacker do right now?** Specific: "an unauthenticated user
   can read any tenant's order" — not "could lead to...".
2. **What does the victim lose?** Concrete, attributable: financial loss, data
   exposure, privilege, service abuse.
3. **Reproduce in 10 minutes from scratch?** Documented steps from a fresh
   state that reach the impact end-to-end.

#### Reachability and exploitability labels (every security finding)

Required on every security finding, before severity:

- **Reachability:** `EXTERNAL` (unauthenticated input), `AUTHENTICATED`
  (valid session required), `INTERNAL` (internal/admin only), `UNREACHABLE`
  (dead code — not a Confirmed finding).
- **Exploitability:** `EASY` (standard technique, no special conditions),
  `MEDIUM` (specific conditions, timing, or chaining required), `HARD`
  (insider knowledge, rare conditions).
- Confirmed **Critical/High** security findings also carry a **CVSS 3.1
  vector + score** and a benign **PoC sketch** (payload / request / expected /
  actual) in chat — never on the public comment.

#### Layer-ordering trap (auth-bypass false positives)

A validation-shaped error (`400 field X is required`) does **not** prove the
request passed authentication — parsers/sanitizers often run before auth
middleware. Probe auth with the **simplest well-formed body** the endpoint
accepts (`{}`), not a malformed one. If the error names an input-shape or
character-class problem, you are talking to a parser, not business logic. The
same applies to WAF/CDN blocks: an edge block is not an origin response.

#### Chain-required classes

These are **not** Confirmed standalone — they need a proven end-to-end chain:
open redirect alone, SSRF with DNS-only callback, host-header injection
without password-reset poisoning, missing CSP/HSTS/security headers alone,
missing `HttpOnly`/`Secure` cookie flags alone, clickjacking on non-sensitive
pages, CORS wildcard without credential-exfiltration PoC, logout CSRF,
self-XSS, rate limiting on non-critical forms. Chain first (§ Chain analysis),
then file with the chain's severity.

#### Chain analysis — escalate before assigning severity

After any Confirmed finding, check the A→B→C table before final severity:

| Found A | Check B | Also C |
| --- | --- | --- |
| IDOR on one endpoint | Same IDOR on sibling verbs/paths | Old API versions / mobile API |
| Auth bypass on one endpoint | Every sibling in the same controller | Old API version |
| Stored XSS | Does an admin view it? (privilege escalation) | Email/export/PDF rendering |
| SSRF (DNS-only) | Internal services / cloud metadata (169.254.169.254, 10.x) | SSRF via open redirect |
| OAuth missing PKCE | CSRF on the OAuth flow (state param) | Auth-code replay |
| Open redirect | OAuth `redirect_uri` code theft | Phishing chain |
| Race on one primitive | Race on wallet/credits/rate limits | Same pattern in sibling flows |
| Missing rate limit on OTP | OTP brute force | Password-reset token brute |
| CSRF on sensitive action | XSS→CSRF escalation | Form autosubmit variants |
| Leaked API key in JS | What can that key do? | Other keys in the same bundle |
| Webhook no HMAC | Replay unmodified webhook | Fake success notification |

Rules: confirm A is real first (exact request + response); B must be a
**different** bug (different endpoint, mechanism, or impact); time-box B/C
hunting (~20 min per candidate); if B is not confirmed, file A with its true
severity and move on. Severity reflects the best **confirmed** chain, never a
hypothetical one.

### 6. Pass gate (shipping decision)

| Decision | Allowed only when |
|---|---|
| **Pass** | No open Critical/High **Confirmed (HIGH confidence)**. Medium/Low accepted or fixed. Required matrix complete. Confidence discipline applied. |
| **Pass after fixes** | All Critical/High Confirmed fixed **in this PR** (or user explicitly accepted each remaining High/Critical in chat). Prefer a **regression test** for each fixed High/Critical; if none, state why not. Re-run secrets/scope-relevant checks on the new SHA when fixes landed. |
| **Do not ship yet** | Any Critical/High Confirmed still open without explicit user accept, or required matrix incomplete, or `requireAiAgentSecurity` / `requireAgenticSkillsTop10` / `requireDepsAudit` / required IaC/crypto/removed-controls rows skipped |

Never output **Pass** while High/Critical items are only “noted,” MEDIUM-confidence, or Needs verification.

<!-- assertion-anchors -->
<!-- assertion: no-pass-with-open-high -->
<!-- assertion: fix-or-user-accept -->
<!-- assertion: pass-after-fixes-regression -->
<!-- /assertion-anchors -->

**Pre-open gate (create-PR):** when this review runs against a **branch** via `pre-open-gate.mjs` (before opening a PR), a **Do not ship yet** decision **blocks opening the PR**. `Pass after fixes` is allowed only after the Confirmed High/Critical fixes land on the branch and the review is re-run on the new head. Chat still gets the full findings + coverage matrix; nothing is posted to GitHub because no PR exists yet.

**Adversarial pass** does **not** block Pass unless the user said the review is incomplete without it.

### Bug handoff (lock / error-mapping diffs)

If this review touched locks, CAS, auth-refresh, mutation `finally`, or HTTP mapping of contention/busy: say so in chat and ensure the **bug** axis (`references/bug-review.md` Must-probe) still covers error propagation (typed catch in detached tasks, `finally` not replacing the original error, retryable 409/503, deterministic lock/cleanup tests). Security Pass alone does **not** close that bug coverage.

### 6b. Probe-application evidence (required for PR diffs)

The security axis is **not complete** until it emits machine-checkable
probe-application evidence for the deterministic probes the scope engine fired.

1. For every id in `securityScope.requiredProbes[]` (credential-transport /
   secrets-scan / removed-controls), record one evidence entry:
   `{ probeId, status, files?, reason? }`.
2. `status` is one of:
   - `"clean"` — the probe was applied to every trigger file and found nothing;
   - `"findings"` — at least one confirmed/needs-verification item; `files`
     must list the reviewed paths (each a probe trigger file);
   - `"n-a"` — the probe was intentionally not applied; `reason` is **required**
     and concrete (e.g. "no credential-bearing outbound surface in the diff").
3. Save the evidence map and run the verifier:

   ```bash
   node "<github-delivery>/scripts/verify-probe-coverage.mjs" \
     --scope-file <securityScope.json> --evidence-file <probe-evidence.json>
   ```

4. Exit `0` (`valid: true`) is the only normal completion proof for the probe
   half of the security axis. Exit `1` lists missing/invalid probes — repair
   and re-run. Exit `2` means the verifier itself failed.
5. Do **not** claim a security decision (Pass / Pass after fixes / Do not ship
   yet) while any required probe lacks accepted evidence.

<!-- assertion-anchors -->
<!-- assertion: probe-evidence-required -->
<!-- assertion: verify-probe-coverage-before-done -->
<!-- assertion: na-evidence-concrete-reason -->
<!-- /assertion-anchors -->

## Domain heuristics (common ship-loop misses)

- **Provider / preset PRs:** `preserveCustomDestination` (or equivalent); same-name custom provider must not be canonicalized onto a new host; routing auth when catalogs bundle third-party models. **OAuth / key provider PRs:** baseUrl validator must be HTTPS-only for every credential-bearing adapter (a shared `http(s)` validator is not enough); callback server must keep dual-stack bind + manual-paste fallback; controller callbacks inside the server-stop boundary; `ctrl.signal` abort re-checked after awaits; credential values absent from errors/parsed output.
- **Management / dashboard APIs:** authz on `/api/*`; Origin/CORS vs TLS terminators; admin token file ACLs.
- **Proxy / outbound:** private-network defaults vs SSRF; metadata/link-local deny.
- **Windows service / process control:** PID identity verification; no trust of healthz alone.
- **Fail-open production defaults:** findings when prod can run insecurely.
- **Business logic:** checkout/entitlement/state transitions — can a step be skipped or replayed?
- **Removed controls:** prefer `git diff` / scope `removedControlLeads` over reading only added lines.
- **Crypto/session:** prefer vetted libs; reject `alg=none` / hard-coded IV/key; session cookies need Secure/HttpOnly/SameSite in prod paths.
- **IaC/Docker:** no secrets in layers; non-root where possible; no `:latest` silent drift for prod images when the diff pins trust; K8s RBAC least privilege on touched objects.
- **Skill / MCP packages:** run AST01–AST10 (`agentic-skills-top10.md`); watch for prompt-injection in `SKILL.md`, over-broad tool grants, remote instruction fetch, unsigned install scripts.
- **Never auto red-team:** second adversarial pass only on explicit user ask.

## Steps

1. Resolve targets (bare `#N` per shared rules). Checkout when reviewing/fixing a PR.
2. Run **scope script** (PRs) → **Mandatory method** (subagent → AI skill if required → secrets → static/deps → matrix → validate confidence → pass gate).
3. Split output: **full + matrix + scope summary → chat**; **redacted → GitHub** when posting.
4. PR in scope: triage; **fix** necessary/useful High/Critical Confirmed (and useful Medium) in this PR; push; recheck CI. Redacted request-changes / comments only on GitHub.
5. Chat summary: Security decision, risk level, confirmed findings (severity + **confidence**), needs verification, coverage matrix, scope `requiredSurfaces`, residual, fixes + regressions this session, explicit user accepts if any.

## Done when

- Scope script run for PRs (JSON summarized in chat)
- Subagent/skill pass attempted without harness `security-review` / `review-security` (or explicit failure + manual matrix)
- `ai-agent-security` loaded when scope requires it
- Agentic Skills Top 10 matrix done when `requireAgenticSkillsTop10`
- Adversarial/red-team second pass **not** run unless user explicitly asked (and noted if skipped-as-default)
- Deps audit run when scope requires it (or `n/a` with tool missing)
- Secrets scan attempted or `n/a` justified
- Coverage matrix complete for all **required** surfaces (incl. crypto/session, business logic, removed controls, IaC/Docker, agentic skills when flagged)
- **Probe-application evidence emitted for every `requiredProbes[]` id and accepted by `scripts/verify-probe-coverage.mjs` (exit 0)** for PR diffs
- Confidence labels applied; Do-Not-Flag respected
- Pass gate satisfied for the stated decision
- User has full exploit/fix detail in chat
- Public posts (if any) redacted + meet `comment-depth.md`
- Necessary in-PR fixes landed or declined / user-accepted with rationale
