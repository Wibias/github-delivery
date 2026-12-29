# External Linux authority transport (PR publication only)

Linux clients can use an independently administered Unix-domain relay to the
existing Windows Hello / TPM Authority host. This is not a Linux signer and does
not install, generate, export or copy any authority signing key or GitHub token.
It does not authorize unattended PRs by itself. Without a real provisioned and
ready authority, high-assurance operations remain blocked.

## Trust boundary and requirements

- An administrator independent from the agent owns the relay host (root), the
  fixed `/run/github-delivery-authority` directory and its root-owned public
  `trust-store.json`. The agent must run as non-root and must not be able to
  elevate to that independent administrator. The complete installed relay program
  and dependency tree, including interpreter and every parent directory, must
  be immutable to the agent, root-owned and non-agent-writable. Never run code
  directly from an agent-writable checkout as root. Use a fixed trusted absolute
  interpreter such as `/usr/bin/python3 -I -S` and a sanitized service
  environment (no agent-supplied `PYTHONPATH`, `PYTHONHOME`, or loader injection). A VM whose agent can become root
  is **not** an acceptable trust boundary.
- The socket is root-owned, mode 0660, with explicit group permission. The relay
  also checks kernel `SO_PEERCRED` for the one configured non-root UID. The
  client verifies the root-owned non-writable path and connected kernel peer UID
  before sending a frame; alternate socket paths are not accepted.
- The root-owned relay configuration (`/etc/github-delivery-authority/config.json`,
  mode 0600) is `{ "host": "authority.example", "port": 22,
  "user": "approval-operator", "clientUid": 1000, "clientGid": 1000 }`.
  The actual values must be independently provisioned and verified. Only the
  root service may read its dedicated SSH transport identity and pinned
  `known_hosts` in the same directory (both mode 0600). The identity is a
  separately provisioned credential for this restricted transport, not a copied
  Windows identity, TPM key, or GitHub credential. No ambient SSH agent,
  forwarding, alternate hosts, remote command arguments, or user-supplied SSH
  configuration are used.
- The Windows administrator must install a tightly restricted forced command
  using the reviewed `authority-host/windows/relay-stdio.mjs` as the sole allowed
  command for that dedicated credential. The absolute Node executable, adapter,
  imported module tree and all parent directories must be operator-owned and
  immutable to the agent, with a sanitized service environment (no agent-supplied
  `NODE_OPTIONS`, module or loader injection). Never execute from an agent-writable
  checkout. No shell, tty, subsystem, forwarding,
  arbitrary exec or alternative login should be available for that credential.
  The command runs under the actual authorized Windows account that can access
  the existing Authority named pipe. It supports the exact framed `status`,
  `authorizeBatch` and `redeemGrant` protocol for maintainer `push_code` and
  `create_pr` only. Status returns only readiness, protocol and signing-key
  identity, not unrelated repositories or lease/session counts. The existing host remains responsible for validating scope,
  repository allowlist, actual human approval, non-exportable signing, expiry,
  and atomic one-use redemption. The Linux client still applies its normal
  mutation gates, head rechecks, idempotency, and signature verification.
- Windows Hello must actually display to the intended human under this
  provisioned account/session. If remote session consent cannot work, stop;
  do not replace it with an agent-controlled approval, silently fall back, or
  keep protection disabled. A successful `status` probe alone is not proof
  that the human approval path or a real PR works.

## Operations

The source relay requires Python 3 and SSH already provided by the system;
client transport uses Python's standard-library Unix peer-credential API.
After a separate administrator-approved provisioning and verification of the
above trust boundary, the administrator runs the reviewed relay source under
root, outside agent control. No installer or automatic privileged service
activation is included. `github-delivery doctor` distinguishes an authenticated
ready external provider from missing/unsupported authority. Normal project
publication continues through the regular broker, not through direct SSH or
GitHub commands from the agent.

No network/SSH/ACL/service setup or production writes are performed by the
source tests. They check framing, method/action allowlists, missing and
untrusted provider rejection, error propagation, peer credential admission, and
existing grant verification, replay and redemption contracts independently.
