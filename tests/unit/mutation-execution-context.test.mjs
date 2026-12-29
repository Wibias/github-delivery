import assert from "node:assert/strict";
import test from "node:test";

import {
  assertScopedTrustedAuthority,
  executeMutationWithAuthority,
  mutationAuthorityOptions,
  mutationRequiresTrustedAuthority,
  planMutationWithAuthority,
} from "../../scripts/lib/mutation-execution-context.mjs";
import {
  lifecycleCommandFor,
  preflightLifecycleMutation,
} from "../../scripts/lib/lifecycle-mutations.mjs";
import {
  boundedSpawnSync,
  DEFAULT_SUBPROCESS_KILL_SIGNAL,
  DEFAULT_SUBPROCESS_TIMEOUT_MS,
} from "../../scripts/lib/subprocess-policy.mjs";

const scoped = {
  verified: true,
  provenance: "trusted_grant",
  claims: { scopeSha256: "a".repeat(64) },
};

const unscoped = {
  verified: true,
  provenance: "trusted_grant",
  claims: { nonce: "legacy" },
};

function pushRequest(overrides = {}) {
  return {
    schemaVersion: 1,
    action: "push_code",
    mutationMode: "maintainer",
    explicitInstruction: true,
    repo: "Wibias/github-delivery",
    remote: "origin",
    branch: "feature/safe",
    expectedRemoteTip: "a".repeat(40),
    originalLocalTip: "e".repeat(40),
    newTip: "b".repeat(40),
    forceWithLease: true,
    ...overrides,
  };
}

const protectedEnv = {
  GITHUB_DELIVERY_AUTHORITY_MODE: "high-assurance",
};

test("canonical subprocess policy always applies a finite deadline", () => {
  let observedOptions = null;
  const result = boundedSpawnSync(
    "gh",
    ["api", "repos/acme/widgets"],
    { encoding: "utf8" },
    {
      timeoutMs: 37,
      spawn(_command, _args, options) {
        observedOptions = options;
        return {
          status: null,
          signal: DEFAULT_SUBPROCESS_KILL_SIGNAL,
          stdout: "",
          stderr: "",
          error: { code: "ETIMEDOUT" },
        };
      },
    },
  );
  assert.equal(DEFAULT_SUBPROCESS_TIMEOUT_MS > 0, true);
  assert.equal(DEFAULT_SUBPROCESS_KILL_SIGNAL, "SIGKILL");
  assert.equal(observedOptions.timeout, 37);
  assert.equal(observedOptions.killSignal, DEFAULT_SUBPROCESS_KILL_SIGNAL);
  assert.match(result.stderr, /subprocess_timeout:gh:37ms/);
});

test("caller-specified subprocess deadlines stay bounded and are preserved", () => {
  let observedOptions = null;
  boundedSpawnSync(
    "git",
    ["status"],
    { timeout: 51, killSignal: "SIGKILL" },
    {
      timeoutMs: 999,
      spawn(_command, _args, options) {
        observedOptions = options;
        return { status: 0, stdout: "", stderr: "" };
      },
    },
  );
  assert.equal(observedOptions.timeout, 51);
  assert.equal(observedOptions.killSignal, "SIGKILL");
});

test("strict trusted authority rejects a verified legacy grant without scope binding", () => {
  assert.throws(
    () =>
      assertScopedTrustedAuthority(unscoped, {
        requireTrustedAuthority: true,
      }),
    /trusted_authority_required:scope_hash_missing/,
  );
});

test("strict trusted authority accepts an exact scoped grant", () => {
  assert.equal(
    assertScopedTrustedAuthority(scoped, { requireTrustedAuthority: true }),
    scoped,
  );
});

test("compatibility mode can still inspect a legacy unscoped grant", () => {
  assert.equal(
    assertScopedTrustedAuthority(unscoped, { requireTrustedAuthority: false }),
    unscoped,
  );
});

test("autonomous execution remains intrinsically high assurance", () => {
  assert.equal(
    mutationRequiresTrustedAuthority({
      mutationMode: "autonomous",
      action: "post_comment",
    }),
    true,
  );
});

test("high-assurance lifecycle and social actions remain intrinsically classified", () => {
  for (const action of [
    "push_code",
    "record_rewrite_baseline",
    "create_pr",
    "update_pr_body",
    "create_issue",
    "assign_issue",
    "resolve_thread",
    "change_draft_state",
    "request_reviewers",
    "close_linked_issue",
    "close_pr",
    "merge_pr",
    "retarget_pr",
    "delete_head_branch",
    "post_review",
    "dismiss_review",
    "post_comment",
    "post_issue_comment",
    "edit_own_comment",
    "reply_bot_thread",
    "reply_human_thread",
    "create_follow_up_issue",
    "post_resolution_record",
  ]) {
    assert.equal(
      mutationRequiresTrustedAuthority({ mutationMode: "review", action }),
      true,
      action,
    );
  }
});

test("social-write authority follows the selected protection mode", () => {
  const request = { mutationMode: "review", action: "post_comment" };
  assert.equal(
    mutationAuthorityOptions({
      request,
      enforceHighAssurance: true,
      config: { schemaVersion: 1, authorityMode: "off" },
      env: {},
    }).requireTrustedAuthority,
    false,
  );
  assert.equal(
    mutationAuthorityOptions({
      request,
      enforceHighAssurance: true,
      config: { schemaVersion: 1, authorityMode: "high-assurance" },
      env: {},
    }).requireTrustedAuthority,
    true,
  );
  assert.equal(
    mutationAuthorityOptions({
      request,
      enforceHighAssurance: false,
      env: { GITHUB_DELIVERY_REQUIRE_TRUSTED_AUTHORITY: "1" },
      config: { schemaVersion: 1, authorityMode: "off" },
    }).requireTrustedAuthority,
    true,
  );
});

test("PR metadata writes cannot execute from caller-asserted authority in high-assurance mode", () => {
  const head = "a".repeat(40);
  for (const request of [
    {
      schemaVersion: 1,
      action: "change_draft_state",
      mutationMode: "maintainer",
      explicitInstruction: true,
      repo: "acme/widgets",
      pr: 42,
      expectedHead: head,
      ready: true,
    },
    {
      schemaVersion: 1,
      action: "request_reviewers",
      mutationMode: "maintainer",
      explicitInstruction: true,
      repo: "acme/widgets",
      pr: 42,
      expectedHead: head,
      reviewers: ["alice"],
    },
  ]) {
    let calls = 0;
    assert.throws(
      () => executeMutationWithAuthority({
        request,
        execute: true,
        env: protectedEnv,
        runner() {
          calls += 1;
          return { status: 0, stdout: "", stderr: "" };
        },
      }),
      /trusted_authority_required/,
      request.action,
    );
    assert.equal(calls, 0, request.action);
  }
});

test("push_code dry-run plans an exact force-with-lease command", () => {
  const plan = planMutationWithAuthority(pushRequest());
  assert.deepEqual(plan.command, [
    "git",
    "push",
    `--force-with-lease=refs/heads/feature/safe:${"a".repeat(40)}`,
    "origin",
    `${"b".repeat(40)}:refs/heads/feature/safe`,
  ]);
});

test("push_code execution cannot reach git without trusted authority in high-assurance mode", () => {
  let calls = 0;
  assert.throws(
    () => executeMutationWithAuthority({
      request: pushRequest(),
      execute: true,
      env: protectedEnv,
      runner() {
        calls += 1;
        return { status: 0, stdout: "", stderr: "" };
      },
    }),
    /trusted_authority_required/,
  );
  assert.equal(calls, 0);
});

test("push preflight binds the named remote to the authorized GitHub repository and tip", () => {
  const calls = [];
  const result = preflightLifecycleMutation({
    request: pushRequest(),
    runner(command, args) {
      calls.push([command, ...args]);
      if (command === "git" && args[0] === "check-ref-format") {
        return { status: 0, stdout: "", stderr: "" };
      }
      if (command === "git" && args[0] === "remote") {
        return { status: 0, stdout: "git@github.com:Wibias/github-delivery.git\n", stderr: "" };
      }
      if (command === "gh" && args[0] === "api" && args[1] === "repos/Wibias/github-delivery") {
        return {
          status: 0,
          stdout: JSON.stringify({
            full_name: "Wibias/github-delivery", html_url: "https://github.com/Wibias/github-delivery",
            ssh_url: "git@github.com:Wibias/github-delivery.git",
          }),
          stderr: "",
        };
      }
      if (command === "git" && args[0] === "ls-remote") {
        return { status: 0, stdout: `${"a".repeat(40)}\trefs/heads/feature/safe\n`, stderr: "" };
      }
      if (command === "git" && args[0] === "merge-base") {
        return { status: 0, stdout: "", stderr: "" };
      }
      throw new Error(`unexpected command: ${command} ${args.join(" ")}`);
    },
  });
  assert.equal(result.expectedRemoteTip, "a".repeat(40));
  assert.equal(result.newTip, "b".repeat(40));
  assert.ok(calls.some((row) => row[0] === "gh" && row[1] === "api" && row[2] === "repos/Wibias/github-delivery"));
});

test("push preflight rejects a remote that resolves to another repository", () => {
  assert.throws(
    () => preflightLifecycleMutation({
      request: pushRequest(),
      runner(command, args) {
        if (command === "git" && args[0] === "check-ref-format") return { status: 0, stdout: "", stderr: "" };
        if (command === "git" && args[0] === "remote") {
          return { status: 0, stdout: "git@github.com:attacker/other.git\n", stderr: "" };
        }
        if (command === "gh" && args[0] === "api" && args[1] === "repos/Wibias/github-delivery") {
          return {
            status: 0,
            stdout: JSON.stringify({
              full_name: "Wibias/github-delivery", html_url: "https://github.com/Wibias/github-delivery",
              ssh_url: "git@github.com:Wibias/github-delivery.git",
            }),
            stderr: "",
          };
        }
        return { status: 0, stdout: "", stderr: "" };
      },
    }),
    /push_remote_repo_mismatch/,
  );
});

test("create_pr lifecycle command is broker-shaped rather than an ad-hoc shell string", () => {
  const command = lifecycleCommandFor({
    action: "create_pr",
    repo: "Wibias/github-delivery",
    base: "main",
    head: "feature/safe",
    title: "Safe PR",
    body: "Body",
    draft: true,
  });
  assert.deepEqual(command.slice(0, 6), ["gh", "api", "repos/Wibias/github-delivery/pulls", "--method", "POST", "--raw-field"]);
  assert.ok(command.includes("draft=true"));
});


test("REST repository identity rejects separately configured foreign push URL and ambiguous URLs", () => {
  const url = "https://github.com/Wibias/github-delivery.git";
  for (const pushUrl of ["https://github.com/other/foreign.git", `${url}\n${url}`, "https://github.com:8443/Wibias/github-delivery", "ext://github.com/Wibias/github-delivery", "https://user@github.com/Wibias/github-delivery", "https://github.com/Wibias/github-delivery?x=1", "https://github.com/Wibias/github-delivery#x", "ssh://other@github.com/Wibias/github-delivery", "ssh://git@github.com:2222/Wibias/github-delivery", "other@github.com:Wibias/github-delivery.git", "https://github.com/Wibias/../Wibias/github-delivery"]) {
    assert.throws(() => preflightLifecycleMutation({ request: pushRequest(), runner(command, args) {
      if (command === "git" && args[0] === "remote") return { status: 0, stdout: args.includes("--push") ? pushUrl : url };
      if (command === "git" && args[0] === "check-ref-format") return { status: 0, stdout: "" };
      if (command === "gh" && args[0] === "api") return { status: 0, stdout: JSON.stringify({ full_name: "Wibias/github-delivery", html_url: url, ssh_url: "git@github.com:Wibias/github-delivery.git" }) };
      throw Error("unexpected command");
    }}), /push_remote_repo_mismatch/);
  }
});
