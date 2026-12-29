# Runtime capabilities

The natural-language request remains the public interface. Before a workflow relies on a local binary, connected GitHub tool, Bugbot, subagents, or another optional facility, the agent builds one runtime capability snapshot and follows its selected fallbacks.

## Discovery

Run internally at workflow start:

```bash
node scripts/runtime-capabilities.mjs --repo OWNER/REPO
```

`--repo` is optional when the probe runs inside the target checkout: it detects the repository from a single canonical GitHub `git remote get-url --all origin` URL. Pass `--repo` explicitly when the checkout is missing or the target differs from the local remote.

The script probes facts available to the local process:

- operating system
- Node.js
- Git
- GitHub CLI
- authenticated REST actor identity (`gh api user`), independent of local CLI login status
- exact REST repository identity through `gh api repos/OWNER/REPO`
- literal REST repository `permissions.push: true`, never inferred from actor identity or readability
- separate rulesets REST and review-thread GraphQL read probes; unsupported or failed optional reads remain degraded rather than inferred from repository readability
- persisted GitHub Delivery watchdog installation/activation state under the active Codex home

Capabilities that exist only in the host may also be declared by the agent environment:

```text
SHIPPING_GITHUB_HOST=codex|cursor|claude|unknown
SHIPPING_GITHUB_CONNECTOR_READ=true|false
SHIPPING_GITHUB_CONNECTOR_WRITE=true|false
SHIPPING_GITHUB_BROKERED_CONNECTOR_WRITE=true|false
SHIPPING_GITHUB_CONNECTOR_RULESETS=true|false
SHIPPING_GITHUB_CONNECTOR_REVIEW_THREADS=true|false
SHIPPING_GITHUB_COMPOSIO=true|false
SHIPPING_GITHUB_BUGBOT=true|false
SHIPPING_GITHUB_SUBAGENTS=true|false
SHIPPING_GITHUB_REVIEW_TOOL=true|false
SHIPPING_GITHUB_PROGRESS_WATCHDOG=none|hooks|stream
```

`CONNECTOR_WRITE` means the host connector has write permission. `BROKERED_CONNECTOR_WRITE` means the github-delivery mutation broker has an adapter that enforces the same request, expected-head, idempotency, exact-text, audit, and verification contract through that connector. Permission without an adapter is not a usable mutation path.

For the progress watchdog, an explicit environment declaration is authoritative for the current controlled runtime. The protected Codex launcher sets `SHIPPING_GITHUB_PROGRESS_WATCHDOG=stream` inside the App Server/client process tree so current-session capability discovery does not depend on a machine-wide guess. A verified current-process `stream` declaration also supersedes stale activation-receipt degradation metadata: a live protected session reports `progressWatchdog: "stream"` with no inherited `streaming_interruption_unavailable` reason from an earlier hooks-only activation state.

When no explicit runtime declaration exists, discovery reads `~/.codex/github-delivery/watchdog-activation.json` (or the equivalent under `CODEX_HOME`). Invalid or missing activation state never upgrades capability. A fresh Codex hook configuration is persisted as `none` with `hook_trust_required` until the expected unchanged non-managed hook definition has been explicitly confirmed trusted; file presence alone is not interpreted as active hooks.

`hooks` means lifecycle-hook enforcement was explicitly verified for the expected definition. It provides per-turn supported-tool guardrails, including duplicate-read protection, semantic evidence reuse where supported, and bounded evidence exploration, but it does not claim hard interruption before a local tool boundary or coverage for hosted tools that bypass local hooks.

`stream` means the current process or host owns the protected App Server launch boundary capable of interrupting an in-flight no-progress turn. The protected launcher observes required generated-text channels plus plan/diff/token progress signals, monitors that contract at runtime, and fails closed if required notification visibility is disabled/lost, the watchdog router fails, or a private `turn/interrupt` errors or is not acknowledged. A process must not continue to describe itself as protected `stream` after that enforcement boundary fails.

`none` means policy-only protection for that capability snapshot. See `references/agent-progress-watchdog.md` for the different guarantees.

For operator-facing status, those modes map to an explicit agent-loop protection level:

- `stream` -> **Full (STREAM)**, including in-flight turn interruption;
- `hooks` -> **Partial (HOOKS)**, with lifecycle/tool-boundary guardrails but no in-flight interruption claim;
- `none` -> **Off (NONE)**, meaning policy-only protection.

The same mapping is returned structurally as `runtime.agentLoopProtection` so workflows and UIs do not have to reinterpret mode strings or accidentally imply that hook-only protection can stop a turn that is already generating.

## Output contract

```json
{
  "schemaVersion": 1,
  "kind": "github-delivery/runtime-capabilities",
  "host": "codex",
  "os": "win32",
  "repo": "OWNER/REPO",
  "tools": {
    "node": true,
    "git": true,
    "gh": true,
    "ghAuthenticated": true
  },
  "github": {
    "repoReadable": true,
    "headWritable": true,
    "brokerWriteAvailable": true,
    "rulesetsReadable": true,
    "reviewThreadsReadable": true
  },
  "runtime": {
    "progressWatchdog": "stream",
    "progressWatchdogAvailable": true,
    "progressWatchdogDegradationReason": null,
    "progressWatchdogLauncherPath": "/path/to/github-delivery/scripts/codex-with-watchdog.mjs",
    "agentLoopProtection": {
      "level": "full",
      "mode": "stream",
      "canInterruptInFlight": true
    }
  },
  "fallbacks": {
    "githubReads": "connector",
    "githubWrites": "connector-broker",
    "rateLimits": "composio",
    "bugReview": "complementary-lenses",
    "standardsReview": "review-tool",
    "parallelism": "subagents",
    "contextEconomy": "streaming-watchdog"
  },
  "degraded": []
}
```

## Workflow rules

- A read-only workflow requires `readyForReadOnly: true`.
- A mutation workflow requires `readyForMutation: true` before the first broker execution.
- Connected GitHub reads are preferred when declared; authenticated `gh` is the fallback.
- A connected write path is usable only when a broker adapter is declared. Otherwise authenticated writable `gh` is used through `github-mutate.mjs`. REST-only providers can report that path when exact REST actor/repository/push evidence is available; GraphQL-only review access remains separate. Discovery does not authorize or prove a write: the existing broker controller, scope, authority, pre-open and mutation checks still apply.
- The write fallback is reported as `connector-broker`, `gh-broker`, or `unavailable`.
- When `gh` is authenticated but no repository could be detected, read/write fallbacks are `unprobed` with `github_repo_not_detected` in `degraded`. Re-run with `--repo OWNER/REPO` or use direct evidence before claiming the write path is blocked.
- Raw connector write permission without a broker adapter produces `github_write_not_brokered` and cannot make the workflow mutation-ready.
- Composio rate-limit checks are preferred when declared; authenticated `gh` is the fallback.
- Bugbot is used only on Cursor when both host and capability declarations permit it. Every other host uses complementary lenses.
- Subagents are used only when declared. Otherwise run the work in-session without claiming fan-out occurred.
- `runtime.progressWatchdog` is `stream`, `hooks`, or `none`; the corresponding `contextEconomy` fallback is `streaming-watchdog`, `lifecycle-hooks`, or `policy-only`.
- `runtime.agentLoopProtection` is the authoritative user-facing protection summary: `full/stream/true`, `partial/hooks/false`, or `off/none/false` for `level/mode/canInterruptInFlight`.
- Workflows inspect that protection level from the startup capability snapshot before relying on runtime interruption. `partial` and `off` must never be described as capable of interrupting an already-generating turn.
- Doctor/setup surfaces the same `Full (STREAM)`, `Partial (HOOKS)`, or `Off (NONE)` distinction so installation state is not confused with active in-flight protection.
- `hooks` is turn-scoped for supported local hook paths. Its evidence budget does not imply hosted WebSearch coverage or mid-generation interruption.
- `stream` is a current controlled-runtime claim, not a promise that an ordinary `codex`/IDE launch is automatically protected. Runtime loss of the required stream contract is fatal to the protected launcher rather than a silent downgrade.
- A current verified `stream` declaration clears stale machine-wide activation degradation for that capability snapshot; `progressWatchdogDegradationReason` remains reserved for degradation that actually applies to the effective current mode.
- `progressWatchdogDegradationReason` can expose `hook_trust_required`, `streaming_interruption_unavailable`, or another concrete activation degradation when that reason applies instead of letting the workflow assume stronger enforcement.
- `progress_watchdog_unavailable` is included in `degraded` when no runtime watchdog is active. A more specific activation reason can still be present in `runtime.progressWatchdogDegradationReason`.
- Missing ruleset or review-thread evidence is degraded capability and must flow into an unknown gate result rather than being guessed.

## Offline fixtures

Tests and incident reproduction can supply probe data without invoking any external command:

```bash
node scripts/runtime-capabilities.mjs --input capability-fixture.json
```

This mode is safe with an empty `PATH` and is used by CI. Explicit fixture declarations can override persisted activation for controlled tests.

## Natural-language example

For `merge PR #32`, the agent:

1. loads `github-delivery` and `references/merge-pr.md`;
2. discovers capabilities, including the explicit agent-loop protection level;
3. stops if no reliable GitHub read or brokered write path exists;
4. runs the authoritative gate;
5. executes broker mutations through `connector-broker` or `gh-broker`;
6. reports degraded fallbacks, including watchdog degradation, when the ideal runtime surface was unavailable.
