# Repository security configuration

The files in this repository define the desired security baseline. GitHub settings must still be applied by a repository administrator after the corresponding workflows have run at least once.

## Main branch ruleset

Apply `.github/repository-policy.json` to `main`:

- require pull requests and resolved conversations
- dismiss stale approvals after new commits
- reject force pushes and branch deletion
- allow merge commits only
- enable **Update branch** and auto-merge
- require the Node 22 Ubuntu compatibility lane, the canonical Node 24 Ubuntu lane, the Node 24 Windows authority lane, Dependency Review, and both CodeQL analyses
- keep bypass access limited to emergency administrators

The architecture contracts run inside the canonical required Node 24 Ubuntu check instead of a separate per-PR workflow. Node 26 compatibility also runs inside that required lane, so a supported-runtime regression cannot be green-lit by an unrequired check.

Do not require Scorecard as a pull-request check because it runs on `main`, schedules, and branch-protection changes rather than on every PR.

## Release boundary

Create an environment named `release` with at least one required reviewer. Restrict deployments to protected release tags matching `v*`. Live Repository Policy CI must observe an active tag ruleset covering that pattern with deletion, non-fast-forward, and update rules. The release workflow must remain tag-only for publication; manual dispatch is validation-only.

## Repository features

Enable dependency graph, Dependabot alerts, Dependabot security updates, secret scanning, push protection, code scanning, and private vulnerability reporting when available for the repository.

## Merge settings

Enable merge commits and disable squash and rebase merges so stacked PR ancestry remains explicit. Enable auto-merge and branch updates. These settings are represented in `.github/repository-policy.json` and should be audited against live repository settings after changes.

## Mutation authority boundary

The broker's legacy `mutationMode`, `explicitInstruction`, and `exactTextConfirmed` request fields remain caller-provided policy assertions. They help a compliant agent avoid accidental writes, but they are not independently authenticated user consent.

Legacy Ed25519 `gd1` verification remains available through `GITHUB_DELIVERY_AUTHORITY_PUBLIC_KEY`. New issuers may instead provide a public-only algorithm-agile trust store through `GITHUB_DELIVERY_AUTHORITY_TRUST_STORE`. Invalid supplied grants fail closed instead of falling back to caller assertions.

Trusted grants bind repository, action, mutation mode, concrete resource identifiers, expected PR head where applicable, exact effect parameters such as merge method/reviewer set, and SHA-256 hashes of human-visible text. New grants may additionally require one-time redemption immediately before the exact GitHub write.

Some actions are high-assurance even without global strict mode. In particular:

- human-thread reply execution requires exact outgoing text plus trusted scoped authority;
- full-review verdict publication is a high-assurance `post_comment` special case and requires trusted scoped authority;
- a format-valid same-actor `[GD]` verdict without durable authority provenance is not accepted as merge-review evidence; and
- destructive actions continue to require the trusted-authority boundary defined by the mutation registry/policy.

Set `GITHUB_DELIVERY_REQUIRE_TRUSTED_AUTHORITY=1` only in a deployment where a trusted issuer actually supplies valid grants. Strict mode remains opt-in and extends trusted-authority enforcement to every executed broker mutation; it is not required to make the built-in high-assurance cases high-assurance.

## Durable full-review verdict provenance

`scripts/github-authorize.mjs` stamps an authorized full-review verdict request with a hidden `github-delivery:review-authority` marker carrying the scoped grant while preserving the human-visible verdict hash.

`scripts/verify-verdict-published.mjs` requires both valid verdict format and valid historical trusted-authority provenance. The grant is re-verified at the GitHub comment creation time and must satisfy the protected review-verdict authority contract, including exact scope and one-time redemption semantics. A generic comment that merely copies the `[GD]` verdict format does not satisfy merge-review evidence.

## Local Windows issuer

`authority-host/windows/` provides the first production issuer integration for Windows 11:

- per-user WinForms tray host;
- repository allowlist that starts empty/default-deny;
- Windows Hello approval for protected/high-assurance batches, including maintainer mode, destructive actions, human-thread replies, and format-recognized full-review verdicts;
- one Hello approval may cover one finite precomputed batch, but each mutation receives a separate exact-scope grant;
- non-exportable ECDSA P-256 key persisted by Microsoft Platform Crypto Provider;
- public-key trust store with `kid`-based active/retiring/retired rotation;
- SQLite approval/grant/nonce ledger with one-time consumption;
- current-user Named Pipe with only `status`, `authorizeBatch`, and `redeemGrant` methods.

Allowlist changes and key rotation are local-UI-only and require Windows Hello. The pipe exposes no arbitrary signing, key export, allowlist mutation, policy mutation, or nonce reset operation. The repository and agent receive public keys and signed grants only, never the private signing key.

The Windows issuer's 60-second grants are redeemed after broker fresh-head/target/idempotency preflight and immediately before the exact mutation process is spawned. If execution fails after redemption, the nonce remains spent; a new human authorization is required.

### Threat-model limit

The v1 Windows host is a per-user desktop process. Its design prevents private-key export, removes generic signing/admin methods from the agent protocol, and requires Windows Hello before protected batch issuance. It does **not** claim to sandbox arbitrary malicious native code already executing as the same Windows user from manipulating that user's desktop/processes. A future hardened deployment may move the signer/ledger into a more isolated service/AppContainer or use a stronger Windows-Hello-bound application-key primitive.

This limitation is explicit so the repository does not overstate the trust boundary.

## Verification

Run:

```text
npm run security:repo
```

The command validates workflow action pins, permission boundaries, checkout credentials, forbidden `pull_request_target` use, and the machine-readable repository policy. It does not claim that GitHub settings have been applied; live settings require a separate authenticated audit.

The required Windows authority lane builds the authority host and runs its unattended self-test, XAML smoke test, self-contained publish validation, and install smoke. Those tests validate the Node/C# canonical-scope fixture, ephemeral ES256 verification, SQLite one-time redemption, mutation classification, compiled WinUI resources, bundled runtime identity, and installed-host startup without duplicating the full JavaScript repository suite on Windows.

For live declared-vs-GitHub drift, run:

```text
node scripts/verify-live-repository-policy.mjs OWNER/REPO
```

That command must use a token with repository admin. Default Actions `GITHUB_TOKEN` cannot see Admin ruleset bypass actors, so empty bypass lists from that identity are incomplete, not a pass. Scheduled Repository Policy CI and pushes to main stay fail-closed. Pull-request CI does not fail when that incomplete-attestation error is the only live gap, so a policy PR can land before `REPOSITORY_POLICY_TOKEN` is configured.

## Publishing toolchain security

GitHub Releases and npm are separate distribution channels. In **Create Release Tag**, set `publish_npm=false` to publish only the attested GitHub assets (including the updater and Windows authority host). This retains the tagged-source checks, repository tests, checksums, SBOM, attestations and protected `release` environment. It does not install or run the isolated npm publisher. Leave the input at its default `true` for both channels. A matching tag pushed directly also requests both channels. For an existing tag, dispatch **Release** on that tag with the desired input. If npm is requested, its job must succeed for both channels to be complete; a failed npm job does not roll back an already verified GitHub Release.

The isolated publisher uses the native [pnpm CLI](https://pnpm.io/installation) for Linux x64 (glibc) and Windows x64. Both platform packages pin 12.30.1 in `.github/npm-publish`. npm installs the matching binary and checks its registry signature and provenance. The verifier requires the matching executable even though npm uses optional dependencies to select the platform. This removes the bundled npm CLI dependencies from the publishing toolchain. The distributed package has no new dependencies.

For a publisher update, pin both platform packages to the same exact version and regenerate the lock against the public registry. Run these checks from a clean, unprivileged checkout. The Linux smoke workflow runs the same gates on publisher PRs.

```sh
npm audit --prefix .github/npm-publish --package-lock-only --include=dev --include=optional --audit-level=moderate --registry=https://registry.npmjs.org
npm ci --prefix .github/npm-publish --include=dev --include=optional --ignore-scripts --registry=https://registry.npmjs.org
(cd .github/npm-publish && npm audit signatures --registry=https://registry.npmjs.org)
node scripts/verify-npm-publish-tree.mjs
node scripts/publish-npm-idempotent.mjs --dry-run
npm run check
```

A dry run exercises packing and publication without comparing an existing registry version. Git file modes can produce different archive digests on Windows and Linux. Use a clean Linux checkout with Git file modes for a registry comparison.

The publisher verifies the file list and SHA-512 digest before passing the same archive to [pnpm publish](https://pnpm.io/cli/publish). It accepts a previously published version only when the digest matches. A registry lookup failure, audit outage, failed signature check or unverified upload fails the job. Inspect Dependabot after changing the lock. Never hide an advisory with a manifest override or dismiss an unresolved finding.

After a successful upload, the publisher checks the exact version immediately. If npm has yet to list the version or pnpm returns an empty integrity field, it retries only the metadata read. The waits total at most ten minutes, excluding the time spent running pnpm. The job reports each wait on stderr. A different checksum, malformed response or failed command stops verification immediately. If the checksum never appears, the job fails. Check the registry before starting any recovery. An empty field during the initial preflight never authorizes an upload.

### Recover npm publication for the current stable release

If the original tag contains a blocked publisher, merge a reviewed repair on the default branch while the package version still matches the latest stable GitHub Release. Run **Create Release Tag** on that branch with both `publish_npm` and `npm_recovery` enabled. This creates a protected `vX.Y.Z-npm.1` tag for the publisher. The original tag stays in place. Recovery skips both the Windows asset build and GitHub Release publication.

Before approving the protected `release` environment, verify that **Release** runs on the helper tag and that the validation log identifies the original tag and commit. Validation checks both commits against the default branch, rebuilds the original release, compares its five reproducible assets with GitHub and verifies the ZIP attestation. The npm job checks out that exact original commit separately from the publisher. It uses [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) via OIDC. The publishing workflow identity belongs to the helper tag. The package source belongs to the original tag.

If verification is interrupted, check the exact registry version and digest first. Retry **Release** on the same helper tag with `publish_npm` enabled. Never move a tag, overwrite a version or create a second GitHub Release for recovery.
