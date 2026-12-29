import assert from "node:assert/strict";
import test from "node:test";

import { executeLifecycleMutationRequest } from "../../scripts/lib/github-lifecycle-mutation-broker.mjs";
import { idempotencyMarker } from "../../scripts/lib/github-mutation-broker.mjs";
import { executeMutationRequest } from "../../scripts/lib/github-mutation-router.mjs";
import { exactIdempotencyRecordMatches } from "../../scripts/lib/idempotency-receipt.mjs";

const HEAD = "a".repeat(40);

function markedBody(body, key) {
  return `${body}\n\n${idempotencyMarker(key)}`;
}

test("exact receipt matcher rejects a PR masquerading as a created issue", () => {
  assert.equal(
    exactIdempotencyRecordMatches({
      actorLogin: "agent",
      request: {
        action: "create_issue",
        title: "Safe issue",
        body: markedBody("Body", "issue-key"),
        idempotencyMarker: idempotencyMarker("issue-key"),
      },
      record: {
        user: { login: "agent" },
        title: "Safe issue",
        body: markedBody("Body", "issue-key"),
        pull_request: { url: "https://api.github.test/pulls/77" },
      },
    }),
    false,
  );
});

test("exact PR receipt matcher rejects the same branch from the wrong head repository", () => {
  const key = "pr-head-repo";
  const marker = idempotencyMarker(key);
  const request = {
    action: "create_pr",
    repo: "acme/widgets",
    base: "main",
    head: "fork-owner:feature/x",
    headRepo: "fork-owner/widgets-fork",
    title: "Add feature",
    body: `Body\n\n${marker}`,
    idempotencyMarker: marker,
  };
  const record = {
    user: { login: "agent" },
    title: "Add feature",
    body: `Body\n\n${marker}`,
    base: { ref: "main", repo: { full_name: "acme/widgets" } },
    head: { ref: "feature/x", label: "fork-owner:feature/x", repo: { full_name: "fork-owner/other-fork" } },
  };

  assert.equal(exactIdempotencyRecordMatches({ record, request, actorLogin: "agent" }), false);
});

test("exact PR receipt matcher binds an unqualified head to the target repository", () => {
  const key = "pr-same-repo";
  const marker = idempotencyMarker(key);
  const request = {
    action: "create_pr",
    repo: "acme/widgets",
    base: "main",
    head: "feature/x",
    title: "Add feature",
    body: `Body\n\n${marker}`,
    idempotencyMarker: marker,
  };
  const record = {
    user: { login: "agent" },
    title: "Add feature",
    body: `Body\n\n${marker}`,
    base: { ref: "main", repo: { full_name: "acme/widgets" } },
    head: { ref: "feature/x", label: "fork-owner:feature/x", repo: { full_name: "fork-owner/widgets-fork" } },
  };

  assert.equal(exactIdempotencyRecordMatches({ record, request, actorLogin: "agent" }), false);
});

test("lifecycle create ignores forged marker records and verifies the exact created issue", () => {
  let created = false;
  let createdBody = null;
  let createCalls = 0;
  const key = "issue-key";
  const marker = idempotencyMarker(key);
  const forgedPr = {
    id: 77,
    number: 77,
    user: { login: "attacker" },
    title: "Safe issue",
    body: `Body\n\n${marker}`,
    pull_request: { url: "https://api.github.test/pulls/77" },
  };

  const result = executeLifecycleMutationRequest({
    request: {
      schemaVersion: 1,
      action: "create_issue",
      mutationMode: "maintainer",
      explicitInstruction: true,
      repo: "acme/widgets",
      title: "Safe issue",
      body: "Body",
      idempotencyKey: key,
    },
    execute: true,
    runner(command, args) {
      if (command === "gh" && args[0] === "api" && String(args[1]).includes("issues?state=all")) {
        const exactIssue = created
          ? [{
              id: 88,
              number: 88,
              user: { login: "agent" },
              title: "Safe issue",
              body: createdBody,
              html_url: "https://github.test/acme/widgets/issues/88",
            }]
          : [];
        return { status: 0, stdout: JSON.stringify([[forgedPr, ...exactIssue]]), stderr: "" };
      }
      if (command === "gh" && args[0] === "api" && args[1] === "user") {
        return { status: 0, stdout: "agent\n", stderr: "" };
      }
      if (command === "gh" && args[0] === "issue" && args[1] === "create") {
        createCalls += 1;
        created = true;
        createdBody = args[args.indexOf("--body") + 1];
        return { status: 0, stdout: "https://github.test/acme/widgets/issues/88\n", stderr: "" };
      }
      throw new Error(`unexpected command: ${command} ${args.join(" ")}`);
    },
  });

  assert.equal(createCalls, 1);
  assert.equal(result.status, "succeeded");
  assert.equal(result.verification.number, 88);
});

test("create_pr idempotency lookup is bounded to the qualified head branch", () => {
  const key = "pr-key";
  let lookupCommand = null;
  let createdBody = null;
  let created = false;

  const result = executeLifecycleMutationRequest({
    request: {
      schemaVersion: 1,
      action: "create_pr",
      mutationMode: "maintainer",
      explicitInstruction: true,
      repo: "acme/widgets",
      base: "main",
      head: "feature/x",
      title: "Add feature",
      body: "Body",
      idempotencyKey: key,
    },
    execute: true,
    runner(command, args) {
      if (command === "gh" && args[0] === "api" && String(args[1]).includes("/pulls?state=all")) {
        lookupCommand = args.join(" ");
        const exactPr = created
          ? [{
              id: 99,
              number: 99,
              state: "open",
              draft: false,
              user: { login: "agent" },
              title: "Add feature",
              base: { ref: "main", repo: { full_name: "acme/widgets" } },
              head: { ref: "feature/x", label: "acme:feature/x", repo: { full_name: "acme/widgets" } },
              body: createdBody,
              html_url: "https://github.test/acme/widgets/pull/99",
            }]
          : [];
        return { status: 0, stdout: JSON.stringify([exactPr]), stderr: "" };
      }
      if (command === "gh" && args[0] === "api" && String(args[1]).includes("/pulls?state=open")) {
        const row = { state: "open", draft: false, body: createdBody,
          head: { ref: "feature/x", repo: { full_name: "acme/widgets" } },
          base: { ref: "main", repo: { full_name: "acme/widgets" } } };
        return { status: 0, stdout: JSON.stringify([created ? [row] : []]), stderr: "" };
      }
      if (command === "gh" && args[0] === "api" && args[1] === "user") {
        return { status: 0, stdout: "agent\n", stderr: "" };
      }
      if (command === "gh" && args[0] === "api" && args[1] === "repos/acme/widgets/pulls" && args.includes("POST")) {
        created = true;
        createdBody = args.find(arg => arg.startsWith("body=")).slice(5);
        return { status: 0, stdout: "https://github.test/acme/widgets/pull/99\n", stderr: "" };
      }
      throw new Error(`unexpected command: ${command} ${args.join(" ")}`);
    },
  });

  assert.ok(lookupCommand, "expected a head-filtered idempotency lookup");
  assert.match(lookupCommand, /head=acme%3Afeature%2Fx/);
  assert.equal(result.status, "succeeded");
});

test("create_pr exact idempotent retry converges before generic duplicate preflight", () => {
  const key = "pr-retry";
  const marker = idempotencyMarker(key);
  let duplicatePreflightCalls = 0;
  let createCalls = 0;

  const result = executeLifecycleMutationRequest({
    request: {
      schemaVersion: 1,
      action: "create_pr",
      mutationMode: "maintainer",
      explicitInstruction: true,
      repo: "acme/widgets",
      base: "main",
      head: "feature/x",
      title: "Add feature",
      body: "Body",
      idempotencyKey: key,
    },
    execute: true,
    runner(command, args) {
      if (command === "gh" && args[0] === "api" && String(args[1]).includes("/pulls?state=all")) {
        assert.match(String(args[1]), /head=acme%3Afeature%2Fx/);
        return {
          status: 0,
          stdout: JSON.stringify([[
            {
              id: 99,
              number: 99,
              state: "open",
              draft: false,
              user: { login: "agent" },
              title: "Add feature",
              base: { ref: "main", repo: { full_name: "acme/widgets" } },
              head: { ref: "feature/x", label: "acme:feature/x", repo: { full_name: "acme/widgets" } },
              body: `Body\n\n${marker}`,
              html_url: "https://github.test/acme/widgets/pull/99",
            },
          ]]),
          stderr: "",
        };
      }
      if (command === "gh" && args[0] === "api" && args[1] === "user") {
        return { status: 0, stdout: "agent\n", stderr: "" };
      }
      if (command === "gh" && args[0] === "api" && String(args[1]).includes("/pulls?state=open")) {
        duplicatePreflightCalls += 1;
        return { status: 0, stdout: "[[]]", stderr: "" };
      }
      if (command === "gh" && args[0] === "api" && args[1] === "repos/acme/widgets/pulls" && args.includes("POST")) {
        createCalls += 1;
        return { status: 0, stdout: "created\n", stderr: "" };
      }
      throw new Error(`unexpected command: ${command} ${args.join(" ")}`);
    },
  });

  assert.equal(result.status, "already_applied");
  assert.equal(result.existingMutation.number, 99);
  assert.equal(duplicatePreflightCalls, 0);
  assert.equal(createCalls, 0);
});

test("social mutation ignores a forged marker from another GitHub actor", () => {
  const key = "comment-key";
  const marker = idempotencyMarker(key);
  let visibleEffects = 0;

  const result = executeMutationRequest({
    request: {
      schemaVersion: 1,
      action: "post_comment",
      mutationMode: "review",
      repo: "acme/widgets",
      pr: 32,
      expectedHead: HEAD,
      body: "Status update",
      idempotencyKey: key,
    },
    execute: true,
    runner(command, args) {
      if (command === "gh" && args[0] === "pr" && args[1] === "view") {
        return { status: 0, stdout: `${HEAD}\n`, stderr: "" };
      }
      if (command === "gh" && args[0] === "api" && String(args[1]).includes("/issues/32/comments")) {
        const record = visibleEffects === 0
          ? {
              id: 55,
              user: { login: "attacker" },
              body: `Status update\n\n${marker}`,
            }
          : {
              id: 56,
              user: { login: "agent" },
              body: `Status update\n\n${marker}`,
              html_url: "https://github.test/acme/widgets/pull/32#issuecomment-56",
            };
        return {
          status: 0,
          stdout: JSON.stringify([[record]]),
          stderr: "",
        };
      }
      if (command === "gh" && args[0] === "api" && args[1] === "user") {
        return { status: 0, stdout: "agent\n", stderr: "" };
      }
      if (command === "gh" && args[0] === "pr" && args[1] === "comment") {
        visibleEffects += 1;
        return { status: 0, stdout: "commented\n", stderr: "" };
      }
      throw new Error(`unexpected command: ${command} ${args.join(" ")}`);
    },
  });

  assert.equal(visibleEffects, 1);
  assert.equal(result.status, "succeeded");
  assert.equal(result.existingMutation, null);
  assert.equal(result.postcondition.body, `Status update\n\n${marker}`);
});

test("social mutation reuses an exact same-actor receipt", () => {
  const key = "comment-key";
  const marker = idempotencyMarker(key);
  let visibleEffects = 0;

  const result = executeMutationRequest({
    request: {
      schemaVersion: 1,
      action: "post_comment",
      mutationMode: "review",
      repo: "acme/widgets",
      pr: 32,
      expectedHead: HEAD,
      body: "Status update",
      idempotencyKey: key,
    },
    execute: true,
    runner(command, args) {
      if (command === "gh" && args[0] === "pr" && args[1] === "view") {
        return { status: 0, stdout: `${HEAD}\n`, stderr: "" };
      }
      if (command === "gh" && args[0] === "api" && String(args[1]).includes("/issues/32/comments")) {
        return {
          status: 0,
          stdout: JSON.stringify([[
            {
              id: 56,
              user: { login: "agent" },
              body: `Status update\n\n${marker}`,
              html_url: "https://github.test/acme/widgets/pull/32#issuecomment-56",
            },
          ]]),
          stderr: "",
        };
      }
      if (command === "gh" && args[0] === "api" && args[1] === "user") {
        return { status: 0, stdout: "agent\n", stderr: "" };
      }
      if (command === "gh" && args[0] === "pr" && args[1] === "comment") {
        visibleEffects += 1;
        return { status: 0, stdout: "commented\n", stderr: "" };
      }
      throw new Error(`unexpected command: ${command} ${args.join(" ")}`);
    },
  });

  assert.equal(visibleEffects, 0);
  assert.equal(result.status, "already_applied");
  assert.equal(result.existingMutation.id, 56);
});

test("same-repository PR publication refuses missing or malformed authenticated actor before POST", () => {
  const request = { schemaVersion: 1, action: "create_pr", mutationMode: "maintainer", explicitInstruction: true,
    repo: "acme/widgets", base: "main", head: "feature/x", title: "Title", body: "Body", idempotencyKey: "actor-required", draft: true };
  for (const response of [{ status: 1, stderr: "HTTP 403" }, { status: 0, stdout: "" }, { status: 0, stdout: "not a login" }]) {
    let writes = 0;
    assert.throws(() => executeLifecycleMutationRequest({ request, execute: true, runner(command, args) {
      assert.equal(command, "gh");
      assert.equal(args[0], "api");
      if (args[1].includes("/pulls?state=all")) return { status: 0, stdout: "[[]]" };
      if (args[1] === "user") return response;
      if (args.includes("POST")) writes++;
      throw Error("unexpected read or write");
    }}), /HTTP 403|idempotency_actor_missing|idempotency_actor_invalid/);
    assert.equal(writes, 0);
  }
});


test("same-repository REST PR refuses a changed authenticated actor after POST", () => {
  const request = { schemaVersion: 1, action: "create_pr", mutationMode: "maintainer", explicitInstruction: true,
    repo: "acme/widgets", base: "main", head: "feature/x", title: "Title", body: "Body", idempotencyKey: "actor-stable", draft: true };
  let row = null, actorReads = 0, writes = 0;
  assert.throws(() => executeLifecycleMutationRequest({ request, execute: true, runner(command, args) {
    assert.equal(command, "gh"); assert.equal(args[0], "api");
    if (args[1].includes("/pulls?")) return { status: 0, stdout: JSON.stringify([row ? [row] : []]) };
    if (args[1] === "user") return { status: 0, stdout: ++actorReads <= 2 ? "agent" : "other" };
    if (args[1] === "repos/acme/widgets/pulls" && args.includes("POST")) {
      writes++;
      row = { state: "open", draft: true, user: { login: "other" }, title: "Title", body: args.find(a => a.startsWith("body=")).slice(5),
        head: { ref: "feature/x", label: "acme:feature/x", repo: { full_name: "acme/widgets" } },
        base: { ref: "main", repo: { full_name: "acme/widgets" } } };
      return { status: 0, stdout: "{}" };
    }
    throw Error("unexpected command");
  }}), /create_pr_authenticated_actor_changed/);
  assert.equal(writes, 1);
  assert.equal(actorReads, 3);
});


test("PR retry cannot recover a closed or differently bound marker record, even on another page", () => {
  const request = { schemaVersion: 1, action: "create_pr", mutationMode: "maintainer", explicitInstruction: true,
    repo: "acme/widgets", base: "main", head: "feature/x", title: "Title", body: "Body",
    idempotencyKey: "exact-open-retry", draft: true };
  const row = { id: 42, number: 42, state: "open", draft: true, user: { login: "agent" }, title: "Title",
    body: markedBody("Body", request.idempotencyKey), html_url: "https://github.com/acme/widgets/pull/42",
    head: { ref: "feature/x", repo: { full_name: "acme/widgets" } }, base: { ref: "main", repo: { full_name: "acme/widgets" } } };
  const other = { ...row, id: 43, number: 43, html_url: "https://github.com/acme/widgets/pull/43" };
  for (const payload of [
    [[{ ...row, state: "closed" }]], [[{ ...row, draft: false }]],
    [[{ ...row, draft: undefined }]], [[{ ...row, title: "Other" }]],
    [[{ ...row, body: markedBody("Other", request.idempotencyKey) }]],
    [[{ ...row, user: { login: "other" } }]], [[{ ...row, base: { ref: "main" } }]],
    [[{ ...row, head: { ref: "feature/x" } }]], [[row], [other]],
    [[row], [{ ...other, state: "closed" }]], [[row], [{ ...other, body: "unmarked" }]],
    [[null, row]], [row],
  ]) {
    let writes = 0;
    assert.throws(() => executeLifecycleMutationRequest({ request, execute: true, runner(command, args) {
      assert.equal(command, "gh"); assert.equal(args[0], "api");
      if (args[1] === "user") return { status: 0, stdout: "agent" };
      if (args[1].includes("/pulls?state=all")) return { status: 0, stdout: JSON.stringify(payload) };
      if (args.includes("POST")) writes++;
      throw Error("unexpected command");
    }}), /create_pr_verification|published_markdown_malformed/);
    assert.equal(writes, 0);
  }
  const exact = executeLifecycleMutationRequest({ request, execute: true, runner(_command, args) {
    if (args[1] === "user") return { status: 0, stdout: "agent" };
    if (args[1].includes("/pulls?state=all")) return { status: 0, stdout: JSON.stringify([[], [row]]) };
    throw Error("unexpected command");
  }});
  assert.equal(exact.status, "already_applied");
  assert.equal(exact.verification.number, 42);
  assert.equal(exact.verification.body, row.body);
});
