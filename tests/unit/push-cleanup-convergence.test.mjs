import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import test from "node:test";

import { tempFixture } from "../helpers/temp-fixture.mjs";
import { executeLifecycleMutationRequest } from "../../scripts/lib/github-lifecycle-mutation-broker.mjs";
import {
  createFileRewriteBaselineStore,
  createMemoryRewriteBaselineStore,
} from "../../scripts/lib/rewrite-baseline-store.mjs";

const SCOPE = { repo: "Wibias/github-delivery", remote: "origin", branch: "feature/safe" };
const OLD = "a".repeat(40);
const NEW = "b".repeat(40);
const BASELINE = "e".repeat(40);
const OTHER = "f".repeat(40);

function pushRequest() {
  return {
    schemaVersion: 1,
    action: "push_code",
    mutationMode: "maintainer",
    repo: SCOPE.repo,
    remote: SCOPE.remote,
    branch: SCOPE.branch,
    expectedRemoteTip: OLD,
    originalLocalTip: BASELINE,
    newTip: NEW,
    forceWithLease: true,
  };
}

function flakyCleanupStore() {
  const inner = createMemoryRewriteBaselineStore();
  inner.create(SCOPE, BASELINE);
  let failNextConsume = true;
  return {
    read(scope) {
      return inner.read(scope);
    },
    create(scope, sha) {
      return inner.create(scope, sha);
    },
    consume(scope, expected) {
      if (failNextConsume) {
        failNextConsume = false;
        throw new Error("injected_cleanup_failure");
      }
      return inner.consume(scope, expected);
    },
  };
}

function repoIdentityResult() {
  return {
    status: 0,
    stdout: JSON.stringify({
      full_name: "Wibias/github-delivery", html_url: "https://github.com/Wibias/github-delivery",
      ssh_url: "git@github.com:Wibias/github-delivery.git",
    }),
    stderr: "",
  };
}

function statefulPushRunner({ initialTip = OLD, ancestor = false } = {}) {
  let remoteTip = initialTip;
  let pushCount = 0;
  return {
    runner(command, args) {
      if (command === "git" && args[0] === "check-ref-format") {
        return { status: 0, stdout: "", stderr: "" };
      }
      if (command === "git" && args[0] === "remote") {
        return { status: 0, stdout: "git@github.com:Wibias/github-delivery.git\n", stderr: "" };
      }
      if (command === "gh" && args[0] === "api" && args[1] === "repos/Wibias/github-delivery") return repoIdentityResult();
      if (command === "git" && args[0] === "ls-remote") {
        return {
          status: 0,
          stdout: remoteTip === "absent" ? "" : `${remoteTip}\trefs/heads/${SCOPE.branch}\n`,
          stderr: "",
        };
      }
      if (command === "git" && args[0] === "merge-base") {
        return { status: ancestor ? 0 : 1, stdout: "", stderr: "" };
      }
      if (command === "git" && args[0] === "rev-parse") {
        return { status: 0, stdout: `${BASELINE}\n`, stderr: "" };
      }
      if (command === "git" && args[0] === "log") {
        return {
          status: 0,
          stdout: `${NEW} ${BASELINE}\n${BASELINE} ${BASELINE}\n`,
          stderr: "",
        };
      }
      if (command === "git" && args[0] === "push") {
        pushCount += 1;
        remoteTip = NEW;
        return { status: 0, stdout: "", stderr: "" };
      }
      throw new Error(`unexpected command: ${command} ${args.join(" ")}`);
    },
    pushCount() {
      return pushCount;
    },
  };
}

function alreadyAppliedContentChangingRunner() {
  return (command, args) => {
    if (command === "git" && args[0] === "check-ref-format") {
      return { status: 0, stdout: "", stderr: "" };
    }
    if (command === "git" && args[0] === "remote") {
      return { status: 0, stdout: "git@github.com:Wibias/github-delivery.git\n", stderr: "" };
    }
    if (command === "gh" && args[0] === "api" && args[1] === "repos/Wibias/github-delivery") return repoIdentityResult();
    if (command === "git" && args[0] === "ls-remote") {
      return {
        status: 0,
        stdout: `${NEW}\trefs/heads/${SCOPE.branch}\n`,
        stderr: "",
      };
    }
    if (command === "git" && args[0] === "merge-base") {
      return { status: 1, stdout: "", stderr: "" };
    }
    if (command === "git" && args[0] === "rev-parse") {
      const tree = String(args[1] || "").startsWith(NEW) ? OTHER : BASELINE;
      return { status: 0, stdout: `${tree}\n`, stderr: "" };
    }
    throw new Error(`unexpected command: ${command} ${args.join(" ")}`);
  };
}

test("a successful push whose cleanup fails converges on exact retry without pushing twice", () => {
  const store = flakyCleanupStore();
  const stateful = statefulPushRunner();

  assert.throws(
    () =>
      executeLifecycleMutationRequest({
        request: pushRequest(),
        execute: true,
        requireTrustedAuthority: false,
        runner: stateful.runner,
        baselineStore: store,
      }),
    /injected_cleanup_failure/,
  );
  assert.equal(stateful.pushCount(), 1);
  assert.equal(store.read(SCOPE), BASELINE);

  const retry = executeLifecycleMutationRequest({
    request: pushRequest(),
    execute: true,
    requireTrustedAuthority: false,
    runner: stateful.runner,
    baselineStore: store,
  });

  assert.equal(retry.status, "already_applied");
  assert.equal(retry.executed, false);
  assert.equal(retry.verification, NEW);
  assert.equal(stateful.pushCount(), 1);
  assert.equal(store.read(SCOPE), null);
});

test("already-applied recovery re-runs rewrite safety instead of bypassing it", () => {
  const store = createMemoryRewriteBaselineStore();
  store.create(SCOPE, BASELINE);

  assert.throws(
    () =>
      executeLifecycleMutationRequest({
        request: pushRequest(),
        execute: true,
        requireTrustedAuthority: false,
        runner: alreadyAppliedContentChangingRunner(),
        baselineStore: store,
      }),
    /content_preserving_rewrite_tree_mismatch/,
  );
  assert.equal(store.read(SCOPE), BASELINE);
});

test("rewrite baseline consume is compare-and-swap when an expected SHA is supplied", () => {
  const store = createMemoryRewriteBaselineStore();
  store.create(SCOPE, BASELINE);

  assert.throws(
    () => store.consume(SCOPE, OTHER),
    /rewrite_baseline_consume_mismatch/,
  );
  assert.equal(store.read(SCOPE), BASELINE);
  assert.equal(store.consume(SCOPE, BASELINE), BASELINE);
  assert.equal(store.read(SCOPE), null);
});

test("file baseline CAS round trip uses native filesystem semantics", () => {
  const root = tempFixture("gd-rewrite-publish-");
  const store = createFileRewriteBaselineStore({
    path: join(root, "rewrite-baselines.json"),
  });

  assert.equal(store.create(SCOPE, BASELINE), BASELINE);
  assert.equal(store.read(SCOPE), BASELINE);
  assert.throws(
    () => store.consume(SCOPE, OTHER),
    /rewrite_baseline_consume_mismatch/,
  );
  assert.equal(store.read(SCOPE), BASELINE);
  assert.equal(store.consume(SCOPE, BASELINE), BASELINE);
  assert.equal(store.read(SCOPE), null);
});

function withReadOnlyLock(t, filePath, fn) {
  const open = fs.openSync;
  const mock = t.mock.method(fs, "openSync", (path, ...args) => {
    if (path === `${filePath}.lock`) throw Object.assign(new Error("EROFS: read-only file system"), { code: "EROFS" });
    return open(path, ...args);
  });
  syncBuiltinESMExports();
  try { return fn(); }
  finally { mock.mock.restore(); syncBuiltinESMExports(); }
}

for (const initialTip of ["absent", OLD]) {
  test(`ordinary push from ${initialTip === "absent" ? "new branch" : "fast-forward"} converges with a read-only empty baseline namespace`, t => {
    const root = tempFixture("gd-empty-readonly-push-");
    const filePath = join(root, "rewrite-baselines.json");
    const store = createFileRewriteBaselineStore({ path: filePath });
    const remote = statefulPushRunner({ initialTip, ancestor: true });
    const request = { ...pushRequest(), expectedRemoteTip: initialTip, forceWithLease: false };
    withReadOnlyLock(t, filePath, () => {
      const output = executeLifecycleMutationRequest({ request, execute: true, requireTrustedAuthority: false, runner: remote.runner, baselineStore: store });
      assert.equal(output.status, "succeeded");
      assert.equal(output.verification, NEW);
      assert.equal(remote.pushCount(), 1);
      const retry = executeLifecycleMutationRequest({ request, execute: true, requireTrustedAuthority: false, runner: remote.runner, baselineStore: store });
      assert.equal(retry.status, "already_applied");
      assert.equal(retry.verification, NEW);
      assert.equal(remote.pushCount(), 1);
    });
    assert.deepEqual(fs.readdirSync(root), []);
  });
}

test("read-only existing baseline rejects before remote mutation and remains recorded", t => {
  const root = tempFixture("gd-existing-readonly-push-");
  const filePath = join(root, "rewrite-baselines.json");
  const store = createFileRewriteBaselineStore({ path: filePath });
  store.create(SCOPE, BASELINE);
  const remote = statefulPushRunner();
  withReadOnlyLock(t, filePath, () => {
    assert.throws(() => executeLifecycleMutationRequest({ request: pushRequest(), execute: true, requireTrustedAuthority: false, runner: remote.runner, baselineStore: store }), { code: "EROFS" });
    assert.equal(remote.pushCount(), 0);
    assert.equal(store.read(SCOPE), BASELINE);
  });
});


test("corrupt legacy baseline blocks ordinary push before remote mutation", () => {
  const root = tempFixture("gd-corrupt-push-");
  const filePath = join(root, "rewrite-baselines.json");
  fs.writeFileSync(filePath, "{");
  const remote = statefulPushRunner({ initialTip: "absent" });
  assert.throws(() => executeLifecycleMutationRequest({ request: { ...pushRequest(), expectedRemoteTip: "absent", forceWithLease: false }, execute: true, requireTrustedAuthority: false, runner: remote.runner, baselineStore: createFileRewriteBaselineStore({ path: filePath }) }), /rewrite_baseline_store_unreadable/);
  assert.equal(remote.pushCount(), 0);
  assert.equal(fs.readFileSync(filePath, "utf8"), "{");
});

test("an absent baseline does not authorize a non-fast-forward rewrite", () => {
  const root = tempFixture("gd-no-rewrite-baseline-");
  const remote = statefulPushRunner();
  assert.throws(() => executeLifecycleMutationRequest({ request: pushRequest(), execute: true, requireTrustedAuthority: false, runner: remote.runner, baselineStore: createFileRewriteBaselineStore({ path: join(root, "rewrite-baselines.json") }) }), /original_local_tip_baseline_required/);
  assert.equal(remote.pushCount(), 0);
});


test("read-only empty store still refuses recording a rewrite baseline", t => {
  const root = tempFixture("gd-readonly-record-");
  const filePath = join(root, "rewrite-baselines.json");
  const store = createFileRewriteBaselineStore({ path: filePath });
  const remote = statefulPushRunner();
  const request = { schemaVersion: 1, action: "record_rewrite_baseline", mutationMode: "maintainer", explicitInstruction: true, ...SCOPE, originalLocalTip: BASELINE };
  const runner = (command, args) => command === "git" && args[0] === "update-ref"
    ? { status: 0, stdout: "", stderr: "" }
    : remote.runner(command, args);
  withReadOnlyLock(t, filePath, () => {
    assert.throws(() => executeLifecycleMutationRequest({ request, execute: true, requireTrustedAuthority: false, runner, baselineStore: store }), { code: "EROFS" });
    assert.equal(store.read(SCOPE), null);
    assert.equal(remote.pushCount(), 0);
  });
});
