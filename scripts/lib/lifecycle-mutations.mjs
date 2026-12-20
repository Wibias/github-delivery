import { classifyCoveringPullRequests, normalizeCoveringPullPages } from "./covering-pr.mjs";
import {
  assertContentPreservingRewrite,
  assertRewriteBaselineGeneration,
  parseReflogGenerationEntries,
} from "./content-preserving-rewrite.mjs";
import { diffPrBodyMedia } from "./pr-body-media.mjs";
import { assertPublishedMarkdown } from "./published-body-integrity.mjs";
import { parseRewriteExemption } from "./rewrite-exemption.mjs";

const LIFECYCLE_ACTIONS = new Set([
  "push_code",
  "record_rewrite_baseline",
  "create_pr",
  "update_pr_body",
  "create_issue",
  "assign_issue",
]);

function required(value, name) {
  if (value === undefined || value === null || value === "") {
    throw new Error(`${name}_required`);
  }
  return value;
}

function positiveInteger(value, name) {
  const number = Number(value);
  if (!Number.isInteger(number) || number <= 0) throw new Error(`${name}_invalid`);
  return number;
}

function exactSha(value, name, { absent = false } = {}) {
  const text = String(required(value, name)).toLowerCase();
  if (absent && text === "absent") return text;
  if (!/^[0-9a-f]{40,64}$/.test(text)) throw new Error(`${name}_invalid`);
  return text;
}

function run(runner, command) {
  const [executable, ...args] = command;
  const result = spawnGitStatus(runner, executable, args);
  if (result.status !== 0) {
    const detail = String(result.stderr || result.stdout || "").trim();
    throw new Error(detail || `mutation_preflight_failed:${result.status}`);
  }
  return String(result.stdout || "").trim();
}

function spawnGitStatus(runner, executable, args) {
  const result = runner(executable, args, {
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
  });
  if (result?.status == null || result.signal) {
    const detail = String(result?.stderr || result?.stdout || "").trim();
    throw new Error(detail || "mutation_preflight_failed:unknown");
  }
  return result;
}

function rewriteExemptionOf(request) {
  return parseRewriteExemption(request.rewriteExemption, "rewrite_exemption_invalid");
}

function isAncestor(runner, ancestor, descendant) {
  const result = spawnGitStatus(runner, "git", ["merge-base", "--is-ancestor", ancestor, descendant]);
  if (result.status === 0) return true;
  if (result.status === 1) return false;
  const detail = String(result.stderr || result.stdout || "").trim();
  throw new Error(detail || `mutation_preflight_failed:${result.status}`);
}

function parseJson(value, errorCode) {
  try {
    return JSON.parse(value || "{}");
  } catch {
    throw new Error(errorCode);
  }
}

function canonicalRemoteUrl(value) {
  const text = String(value || "").trim();
  if (!text) return null;
  if (/^[^@\s]+@[^:\s]+:.+/.test(text)) {
    const [, host, path] = text.match(/^[^@\s]+@([^:\s]+):(.+)$/) || [];
    if (!host || !path) return null;
    return `${host.toLowerCase()}/${path.replace(/^\/+|\.git$/g, "")}`;
  }
  try {
    const url = new URL(text);
    const path = url.pathname.replace(/^\/+|\.git$/g, "");
    return `${url.hostname.toLowerCase()}/${path}`;
  } catch {
    return null;
  }
}

function assertRemoteRepoIdentity(request, runner) {
  const remote = String(required(request.remote, "remote"));
  const actualUrl = run(runner, ["git", "remote", "get-url", remote]);
  const repoJson = run(runner, [
    "gh",
    "repo",
    "view",
    String(required(request.repo, "repo")),
    "--json",
    "url,sshUrl",
  ]);
  const repo = parseJson(repoJson, "push_repo_identity_invalid_json");
  const actual = canonicalRemoteUrl(actualUrl);
  const allowed = new Set([canonicalRemoteUrl(repo?.url), canonicalRemoteUrl(repo?.sshUrl)].filter(Boolean));
  if (!actual || !allowed.has(actual)) {
    throw new Error(`push_remote_repo_mismatch:${actual || "unreadable"}`);
  }
}

function verifyFork(request, runner) {
  const { repo, forkRepo, remote, base, reviewedBase } = request;
  if (![repo, forkRepo].every(name => /^[\w-]+\/[\w.-]+$/.test(name)) ||
      sameRepo(repo, forkRepo) || !base || !/^[\da-f]{40,64}$/.test(reviewedBase)) {
    throw new Error("fork_scope_invalid");
  }
  const login = run(runner, ["gh", "api", "user", "--jq", ".login"]);
  const fork = parseJson(run(runner, ["gh", "api", `repos/${forkRepo}`]), "fork_invalid_json");
  if (!fork.fork || !sameRepo(fork.full_name, forkRepo) || !sameRepo(fork.owner?.login, login) ||
      !sameRepo(fork.parent?.full_name, repo) || fork.permissions?.push !== true) {
    throw new Error("fork_ownership_or_parent_mismatch");
  }
  const urls = new Set([fork.clone_url, fork.ssh_url].filter(Boolean));
  for (const flags of [["--all"], ["--push", "--all"]]) {
    const url = run(runner, ["git", "remote", "get-url", ...flags, remote]);
    if (!urls.has(url)) throw new Error("fork_remote_mismatch");
  }
  const sha = run(runner, ["gh", "api", `repos/${repo}/branches/${encodeURIComponent(base)}`, "--jq", ".commit.sha"]);
  if (sha !== reviewedBase) throw new Error("fork_reviewed_base_changed");
  return sha;
}

function assertPushTarget(request, runner, baselineStore) {
  const remote = String(required(request.remote, "remote"));
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(remote)) throw new Error("remote_invalid");
  const branch = String(required(request.branch, "branch"));
  run(runner, ["git", "check-ref-format", `refs/heads/${branch}`]);
  if (request.forkRepo) {
    if (request.expectedRemoteTip !== "absent") throw new Error("fork_publication_requires_new_branch");
    verifyFork(request, runner);
  } else {
    assertRemoteRepoIdentity(request, runner);
  }

  const expected = exactSha(request.expectedRemoteTip, "expected_remote_tip", { absent: true });
  const originalLocalTip = exactSha(request.originalLocalTip, "original_local_tip");
  const newTip = exactSha(request.newTip, "new_tip");
  const remoteRow = run(runner, ["git", "ls-remote", "--heads", remote, `refs/heads/${branch}`]);
  const observed = remoteRow ? String(remoteRow.split(/\s+/)[0] || "").toLowerCase() : "absent";
  if (observed !== expected) {
    throw new Error(`expected_remote_tip_mismatch: expected ${expected}, observed ${observed || "absent"}`);
  }
  if (request.forceWithLease !== true && expected !== "absent") {
    run(runner, ["git", "merge-base", "--is-ancestor", expected, newTip]);
  }
  if (expected !== "absent" && request.forceWithLease === true && !isAncestor(runner, expected, newTip)) {
    const exemption = rewriteExemptionOf(request);
    if (!exemption) {
      if (!baselineStore || typeof baselineStore.read !== "function") {
        throw new Error("original_local_tip_baseline_required");
      }
      const recorded = baselineStore.read({ repo: request.repo, remote, branch });
      if (!recorded) throw new Error("original_local_tip_baseline_required");
      if (recorded !== originalLocalTip) {
        throw new Error(
          `original_local_tip_baseline_mismatch: expected ${recorded}, observed ${originalLocalTip}`,
        );
      }
      if (recorded === newTip) throw new Error("original_local_tip_tautological");
      const originalTree = run(runner, ["git", "rev-parse", `${recorded}^{tree}`]);
      const nextTree = run(runner, ["git", "rev-parse", `${newTip}^{tree}`]);
      assertContentPreservingRewrite({ originalTree, newTree: nextTree });
      const reflog = spawnGitStatus(runner, "git", [
        "log",
        "-g",
        "--format=%H %T",
        `refs/heads/${branch}`,
      ]);
      if (reflog.status !== 0) {
        throw new Error("rewrite_baseline_generation_unproven");
      }
      assertRewriteBaselineGeneration({
        recorded,
        newTip,
        recordedTree: originalTree,
        entries: parseReflogGenerationEntries(reflog.stdout),
        isAncestor: (sha, recordedSha) => isAncestor(runner, sha, recordedSha),
      });
    }
  }
  return { remote, branch, expectedRemoteTip: expected, originalLocalTip, newTip };
}

function assertRewriteBaselineCapture(request, runner, baselineStore) {
  const remote = String(required(request.remote, "remote"));
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(remote)) throw new Error("remote_invalid");
  const branch = String(required(request.branch, "branch"));
  const originalLocalTip = exactSha(request.originalLocalTip, "original_local_tip");
  run(runner, ["git", "check-ref-format", `refs/heads/${branch}`]);
  assertRemoteRepoIdentity(request, runner);
  const observed = exactSha(
    run(runner, ["git", "rev-parse", "--verify", `refs/heads/${branch}`]),
    "observed_local_tip",
  );
  if (observed !== originalLocalTip) {
    throw new Error(
      `original_local_tip_baseline_head_mismatch: expected ${originalLocalTip}, observed ${observed}`,
    );
  }
  if (!baselineStore || typeof baselineStore.read !== "function") {
    throw new Error("rewrite_baseline_store_required");
  }
  if (baselineStore.read({ repo: request.repo, remote, branch })) {
    throw new Error("rewrite_baseline_already_exists");
  }
  return { remote, branch, originalLocalTip };
}

function validateApprovedMediaRemovals(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error("approved_media_removals_invalid");
  return value.map((entry) => {
    if (typeof entry !== "string" || !entry.trim()) throw new Error("approved_media_removal_invalid");
    return entry.trim();
  });
}

function canonicalIssueLabels(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error("labels_invalid");
  const labelsByIdentity = new Map();
  for (const entry of value) {
    if (typeof entry !== "string" || !entry.trim()) throw new Error("label_invalid");
    const label = entry.trim();
    const identity = label.toLowerCase();
    if (!labelsByIdentity.has(identity)) labelsByIdentity.set(identity, label);
  }
  return [...labelsByIdentity.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([, label]) => label);
}

function assertUpdatePrBodySafe(request, runner) {
  const repo = String(required(request.repo, "repo"));
  const pr = positiveInteger(request.pr, "pr");
  const expectedHead = exactSha(request.expectedHead, "expected_head");
  const raw = run(runner, [
    "gh",
    "pr",
    "view",
    String(pr),
    "--repo",
    repo,
    "--json",
    "headRefOid,body",
  ]);
  const observed = parseJson(raw, "update_pr_body_preflight_invalid_json");
  const observedHead = exactSha(observed?.headRefOid, "observed_head");
  if (observedHead !== expectedHead) {
    throw new Error(`expected_head_mismatch: expected ${expectedHead}, observed ${observedHead}`);
  }

  const approvedMediaRemovals = validateApprovedMediaRemovals(request.approvedMediaRemovals);
  const media = diffPrBodyMedia(observed?.body || "", String(required(request.body, "body")), approvedMediaRemovals);
  if (media.unapprovedMissing.length > 0) {
    throw new Error(`pr_body_media_removal_unapproved:${media.unapprovedMissing.join(",")}`);
  }
  return { observedHead, media };
}

function sameRepo(left, right) {
  return String(left || "").toLowerCase() === String(right || "").toLowerCase();
}

function splitHead(repo, head) {
  const targetOwner = String(repo).split("/")[0];
  const value = String(head).trim();
  if (!value) throw new Error("head_invalid");
  const separator = value.indexOf(":");
  if (separator < 0) return { owner: targetOwner, branch: value, explicitOwner: false };
  if (value.indexOf(":", separator + 1) >= 0) throw new Error("head_invalid");
  const owner = value.slice(0, separator).trim();
  const branch = value.slice(separator + 1).trim();
  if (!owner || !branch) throw new Error("head_invalid");
  return { owner, branch, explicitOwner: true };
}

function optionalHeadRepo(request) {
  if (request.headRepo === undefined || request.headRepo === null) return null;
  const value = String(request.headRepo).trim();
  if (!value) throw new Error("head_repo_required");
  if (!/^[^/\s]+\/[^/\s]+$/.test(value)) throw new Error("head_repo_invalid");
  return value;
}

function createPrHeadIdentity(request) {
  const repo = String(required(request.repo, "repo")).trim();
  const head = splitHead(repo, required(request.head, "head"));
  const headRepo = optionalHeadRepo(request);
  if (headRepo) {
    const headRepoOwner = headRepo.split("/")[0];
    if (head.explicitOwner && headRepoOwner.toLowerCase() !== head.owner.toLowerCase()) {
      throw new Error("head_owner_repo_mismatch");
    }
    if (!head.explicitOwner && !sameRepo(headRepo, repo)) {
      throw new Error("head_repo_requires_qualified_head");
    }
  }
  return {
    ...head,
    headRepo,
    intendedHeadRepo: headRepo ?? (head.explicitOwner ? null : repo),
  };
}

function createPrCommand(request, repo) {
  const identity = createPrHeadIdentity(request);
  const base = String(required(request.base, "base"));
  const head = String(required(request.head, "head"));
  const title = String(required(request.title, "title"));
  const body = String(required(request.body, "body"));

  if (identity.headRepo) {
    const headRepoName = identity.headRepo.split("/")[1];
    const command = [
      "gh",
      "api",
      `repos/${repo}/pulls`,
      "--method",
      "POST",
      "--raw-field",
      `title=${title}`,
      "--raw-field",
      `head=${head}`,
      "--raw-field",
      `head_repo=${headRepoName}`,
      "--raw-field",
      `base=${base}`,
      "--raw-field",
      `body=${body}`,
    ];
    if (request.draft === true) command.push("--field", "draft=true");
    return command;
  }

  const command = [
    "gh",
    "pr",
    "create",
    "--repo",
    repo,
    "--base",
    base,
    "--head",
    head,
    "--title",
    title,
    "--body",
    body,
  ];
  if (request.draft === true) command.push("--draft");
  return command;
}

function publishedHeadScope(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const repo = String(value.repo || "").trim();
  const remote = String(value.remote || "").trim();
  const branch = String(value.branch || "").trim();
  const base = String(value.base || "").trim();
  const sha = String(value.sha || "").trim().toLowerCase();
  if (!/^[^/\s]+\/[^/\s]+$/.test(repo) || !remote || !branch || !base) return null;
  if (!/^[0-9a-f]{40,64}$/.test(sha)) return null;
  return { repo, remote, branch, base, sha };
}

function assertPublishedHeadScope(request) {
  const scope = publishedHeadScope(request.publishedHead);
  if (!scope) throw new Error("published_head_invalid");
  if (!sameRepo(scope.repo, request.repo)) throw new Error("published_head_repo_mismatch");
  if (scope.base !== String(request.base || "")) throw new Error("published_head_base_mismatch");
  const identity = createPrHeadIdentity(request);
  if (scope.branch !== identity.branch) throw new Error("published_head_branch_mismatch");
  return scope;
}

function readRemoteHead(runner, remote, branch) {
  const row = run(runner, ["git", "ls-remote", "--heads", remote, `refs/heads/${branch}`]);
  return row ? String(row.split(/\s+/)[0] || "").toLowerCase() : "absent";
}

export function verifyPublishedHead({ request, runner } = {}) {
  const scope = assertPublishedHeadScope(request);
  const repo = String(required(request.repo, "repo"));
  const remote = String(required(scope.remote, "published_head_remote"));
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(remote)) throw new Error("published_head_remote_invalid");
  const branch = String(required(scope.branch, "published_head_branch"));
  const base = String(required(scope.base, "published_head_base"));
  run(runner, ["git", "check-ref-format", `refs/heads/${branch}`]);
  run(runner, ["git", "check-ref-format", `refs/heads/${base}`]);
  if (request.forkRepo && request.headRepo !== request.forkRepo) throw new Error("fork_head_mismatch");
  const forkBase = request.forkRepo ? verifyFork({ ...request, remote }, runner) : null;
  if (!forkBase) assertRemoteRepoIdentity({ repo, remote }, runner);
  const observed = readRemoteHead(runner, remote, branch);
  if (observed === "absent") throw new Error("published_head_branch_absent");
  if (observed !== scope.sha) {
    throw new Error(`published_head_mismatch: expected ${scope.sha}, observed ${observed}`);
  }
  const baseSha = forkBase ?? readRemoteHead(runner, remote, base);
  if (baseSha === "absent") throw new Error("published_head_base_absent");
  const ancestry = String(
    run(runner, [
      "gh",
      "api",
      `repos/${repo}/compare/${baseSha}...${scope.sha}`,
      "--jq",
      ".status",
    ]) || "",
  ).trim().toLowerCase();
  if (ancestry !== "ahead" && ancestry !== "identical") {
    throw new Error(`published_head_not_descendant: ${ancestry || "unknown"}`);
  }
  return {
    kind: "github-delivery/published-head-verification",
    repo,
    remote,
    branch,
    base,
    sha: scope.sha,
    observedSha: observed,
    baseSha,
    ancestry,
  };
}

function assertCreatePrNotDuplicate(request, runner) {
  const repo = String(required(request.repo, "repo"));
  const base = String(required(request.base, "base"));
  const { owner, branch, intendedHeadRepo } = createPrHeadIdentity(request);
  const headLabel = `${owner}:${branch}`;
  const endpoint = `repos/${repo}/pulls?state=open&head=${encodeURIComponent(headLabel)}&per_page=100`;
  const raw = run(runner, ["gh", "api", endpoint, "--paginate", "--slurp"]);
  const payload = parseJson(raw || "[]", "create_pr_preflight_invalid_json");
  const rows = normalizeCoveringPullPages(payload, repo);
  const result = classifyCoveringPullRequests({
    intendedRepo: repo,
    intendedHeadRepo,
    intendedHead: branch,
    intendedBase: base,
    rows,
  });
  if (result.state === "reuse") {
    throw new Error(`create_pr_existing:${result.pullRequest.number}:${result.pullRequest.url}`);
  }
  if (result.state === "ambiguous") {
    throw new Error(`create_pr_ambiguous:${result.matches.map((entry) => entry.number).join(",")}`);
  }
  return result;
}

export function validateLifecycleMutation(request = {}) {
  if (!LIFECYCLE_ACTIONS.has(request.action)) return false;
  switch (request.action) {
    case "push_code":
      required(request.remote, "remote");
      required(request.branch, "branch");
      exactSha(request.expectedRemoteTip, "expected_remote_tip", { absent: true });
      exactSha(request.originalLocalTip, "original_local_tip");
      exactSha(request.newTip, "new_tip");
      if (typeof request.forceWithLease !== "boolean") throw new Error("force_with_lease_required");
      rewriteExemptionOf(request);
      break;
    case "record_rewrite_baseline":
      required(request.remote, "remote");
      required(request.branch, "branch");
      exactSha(request.originalLocalTip, "original_local_tip");
      break;
    case "create_pr":
      required(request.base, "base");
      createPrHeadIdentity(request);
      required(request.title, "title");
      required(request.body, "body");
      assertPublishedMarkdown(request.body);
      required(request.idempotencyKey, "idempotency_key");
      if (request.publishedHead !== undefined) assertPublishedHeadScope(request);
      break;
    case "update_pr_body":
      positiveInteger(request.pr, "pr");
      exactSha(request.expectedHead, "expected_head");
      required(request.body, "body");
      assertPublishedMarkdown(request.body);
      validateApprovedMediaRemovals(request.approvedMediaRemovals);
      break;
    case "create_issue":
      required(request.title, "title");
      required(request.body, "body");
      assertPublishedMarkdown(request.body);
      required(request.idempotencyKey, "idempotency_key");
      canonicalIssueLabels(request.labels);
      break;
    case "assign_issue":
      positiveInteger(request.issue, "issue");
      required(request.assignee, "assignee");
      break;
  }
  return true;
}

export function lifecycleCommandFor(request = {}) {
  if (!LIFECYCLE_ACTIONS.has(request.action)) return null;
  const repo = String(required(request.repo, "repo"));
  switch (request.action) {
    case "push_code": {
      const branch = String(required(request.branch, "branch"));
      const expected = exactSha(request.expectedRemoteTip, "expected_remote_tip", { absent: true });
      const newTip = exactSha(request.newTip, "new_tip");
      const remote = String(required(request.remote, "remote"));
      // An explicitly requested ordinary fast-forward needs no force or lease
      // flag. assertPushTarget already proved the expected tip and ancestry.
      if (request.forceWithLease === false && expected !== "absent") {
        return ["git", "push", remote, `${newTip}:refs/heads/${branch}`];
      }
      const leaseExpectation = expected === "absent" ? "" : expected;
      return [
        "git",
        "push",
        `--force-with-lease=refs/heads/${branch}:${leaseExpectation}`,
        remote,
        `${newTip}:refs/heads/${branch}`,
      ];
    }
    case "record_rewrite_baseline": {
      const branch = String(required(request.branch, "branch"));
      const sha = exactSha(request.originalLocalTip, "original_local_tip");
      return ["git", "update-ref", `refs/heads/${branch}`, sha, sha];
    }
    case "create_pr":
      return createPrCommand(request, repo);
    case "update_pr_body":
      return [
        "gh",
        "pr",
        "edit",
        String(positiveInteger(request.pr, "pr")),
        "--repo",
        repo,
        "--body",
        String(required(request.body, "body")),
      ];
    case "create_issue": {
      const command = [
        "gh",
        "issue",
        "create",
        "--repo",
        repo,
        "--title",
        String(required(request.title, "title")),
        "--body",
        String(required(request.body, "body")),
      ];
      for (const label of canonicalIssueLabels(request.labels)) {
        command.push("--label", label);
      }
      return command;
    }
    case "assign_issue":
      return [
        "gh",
        "issue",
        "edit",
        String(positiveInteger(request.issue, "issue")),
        "--repo",
        repo,
        "--add-assignee",
        String(required(request.assignee, "assignee")),
      ];
    default:
      return null;
  }
}

export function preflightLifecycleMutation({ request, runner, baselineStore, publishedHeadVerification = null }) {
  if (request.action === "push_code") return assertPushTarget(request, runner, baselineStore);
  if (request.action === "record_rewrite_baseline") {
    return assertRewriteBaselineCapture(request, runner, baselineStore);
  }
  if (request.action === "update_pr_body") return assertUpdatePrBodySafe(request, runner);
  if (request.action === "create_pr") {
    const published = request.publishedHead
      ? (publishedHeadVerification || verifyPublishedHead({ request, runner }))
      : null;
    const duplicate = assertCreatePrNotDuplicate(request, runner);
    return published ? { ...duplicate, publishedHead: published } : duplicate;
  }
  return null;
}

export function verifyLifecycleMutation({ request, runner, baselineStore }) {
  if (request.action === "record_rewrite_baseline") {
    const remote = String(required(request.remote, "remote"));
    const branch = String(required(request.branch, "branch"));
    const expected = exactSha(request.originalLocalTip, "original_local_tip");
    if (!baselineStore || typeof baselineStore.create !== "function") {
      throw new Error("rewrite_baseline_store_required");
    }
    const observed = exactSha(
      run(runner, ["git", "rev-parse", "--verify", `refs/heads/${branch}`]),
      "observed_local_tip",
    );
    if (observed !== expected) {
      throw new Error(
        `original_local_tip_baseline_head_mismatch: expected ${expected}, observed ${observed}`,
      );
    }
    const scope = { repo: request.repo, remote, branch };
    baselineStore.create(scope, expected);
    const recorded = baselineStore.read(scope);
    if (recorded !== expected) {
      throw new Error(
        `rewrite_baseline_verification_failed: expected ${expected}, observed ${recorded || "missing"}`,
      );
    }
    return recorded;
  }
  if (request.action === "push_code") {
    const remote = String(required(request.remote, "remote"));
    const branch = String(required(request.branch, "branch"));
    const expected = exactSha(request.newTip, "new_tip");
    const row = run(runner, ["git", "ls-remote", "--heads", remote, `refs/heads/${branch}`]);
    const observed = row ? String(row.split(/\s+/)[0] || "").toLowerCase() : "absent";
    if (observed !== expected) {
      throw new Error(`push_verification_failed: expected ${expected}, observed ${observed}`);
    }
    if (baselineStore && typeof baselineStore.consume === "function") {
      baselineStore.consume({ repo: request.repo, remote, branch });
    }
    return observed;
  }
  if (request.action === "update_pr_body") {
    const observed = run(runner, [
      "gh",
      "pr",
      "view",
      String(positiveInteger(request.pr, "pr")),
      "--repo",
      String(required(request.repo, "repo")),
      "--json",
      "body",
      "--jq",
      ".body",
    ]);
    if (observed !== String(required(request.body, "body"))) {
      throw new Error("update_pr_body_verification_failed");
    }
    assertPublishedMarkdown(observed, { expected: String(request.body) });
    return observed;
  }
  if (request.action === "create_pr") {
    const repo = String(required(request.repo, "repo"));
    const head = String(required(request.head, "head"));
    if (request.publishedHead) {
      const scope = assertPublishedHeadScope(request);
      if (request.forkRepo) {
        const endpoint = `repos/${repo}/pulls?state=open&head=${encodeURIComponent(head)}&base=${encodeURIComponent(request.base)}`;
        const rows = parseJson(run(runner, ["gh", "api", endpoint]), "fork_pr_invalid_json");
        const matches = rows.filter(row => sameRepo(row.head?.repo?.full_name, request.forkRepo) &&
          row.head.ref === scope.branch && row.head.sha === scope.sha && row.base?.ref === scope.base &&
          sameRepo(row.base.repo?.full_name, repo) && row.draft === true);
        if (matches.length !== 1 || (request.idempotencyMarker && !matches[0].body?.includes(request.idempotencyMarker))) {
          throw new Error("fork_pr_verification_failed");
        }
        assertPublishedMarkdown(matches[0].body);
        return { body: matches[0].body, headRefOid: scope.sha, url: matches[0].html_url };
      }
      const raw = run(runner, [
        "gh",
        "pr",
        "view",
        head,
        "--repo",
        repo,
        "--json",
        "body,headRefOid",
      ]);
      const payload = parseJson(raw, "create_pr_verification_invalid_json");
      const observedHead = exactSha(payload?.headRefOid, "create_pr_observed_head");
      if (observedHead !== scope.sha) {
        throw new Error(`create_pr_head_mismatch: expected ${scope.sha}, observed ${observedHead}`);
      }
      assertPublishedMarkdown(String(payload?.body || ""));
      return { body: String(payload?.body || ""), headRefOid: observedHead };
    }
    const observed = run(runner, [
      "gh",
      "pr",
      "view",
      head,
      "--repo",
      repo,
      "--json",
      "body",
      "--jq",
      ".body",
    ]);
    assertPublishedMarkdown(observed);
    return observed;
  }
  if (request.action === "create_issue") {
    assertPublishedMarkdown(String(required(request.body, "body")));
    return true;
  }
  if (request.action === "assign_issue") {
    const output = run(runner, [
      "gh",
      "issue",
      "view",
      String(positiveInteger(request.issue, "issue")),
      "--repo",
      String(required(request.repo, "repo")),
      "--json",
      "assignees",
    ]);
    const payload = parseJson(output || "{}", "assign_issue_verification_invalid_json");
    const expected = String(required(request.assignee, "assignee")).toLowerCase();
    const assigned = (payload.assignees || []).some(
      (entry) => String(entry?.login || "").toLowerCase() === expected,
    );
    if (!assigned) throw new Error(`assign_issue_verification_failed:${expected}`);
    return output;
  }
  return null;
}
