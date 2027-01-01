import { commentProof } from "../fixtures/comment-review-proof.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { buildCreatePrPublicationPlan } from "../../scripts/lib/create-pr-publication-plan.mjs";
import { createPrPublicationPlanLock } from "../../scripts/lib/create-pr-publication-state.mjs";
import {
  createDeliveryWorkflowController,
  readDeliveryWorkflowCheckpoint,
  writeDeliveryWorkflowCheckpoint,
} from "../../scripts/lib/delivery-workflow-controller.mjs";
import {
  lockCreatePrPublicationPlanCheckpoint,
  mutationExecutionContextFromCheckpoint,
} from "../../scripts/lib/mutation-checkpoint.mjs";
import { executeMutationDocument } from "../../scripts/lib/mutation-document-execution.mjs";

const DELIVERY_CONTROLLER = fileURLToPath(
  new URL("../../scripts/delivery-controller.mjs", import.meta.url),
);
const BASE = "a".repeat(40);
const HEAD = "b".repeat(40);

function createPrRequest(overrides = {}) {
  return {
    schemaVersion: 1,
    action: "create_pr",
    mutationMode: "maintainer",
    repo: "acme/widgets",
    base: "main",
    head: "fix/issue-95",
    title: "Fix issue 95",
    body: "Refs #95",
    draft: true,
    idempotencyKey: "issue-95-pr",
    ...overrides,
  };
}

function publicationPlan(checkpoint, createOverrides = {}) {
  const create = createPrRequest(createOverrides);
  return buildCreatePrPublicationPlan({
    repo: create.repo,
    remote: "origin",
    branch: create.head,
    base: create.base,
    expectedRemoteTip: "absent",
    originalLocalTip: HEAD,
    newTip: HEAD,
    title: create.title,
    body: create.body,
    idempotencyKey: create.idempotencyKey,
    checkpoint,
  });
}

function createCheckpoint() {
  const controller = createDeliveryWorkflowController({
    workflow: "create-pr-for-issue",
    repo: "acme/widgets",
    baseSha: BASE,
    headSha: HEAD,
    preOpenGate: {
      decision: "ready",
      runtime: { version: 1, required: false },
      repo: "acme/widgets",
      baseRef: "main",
      headRef: "fix/issue-95",
      baseSha: BASE,
      headSha: HEAD,
      diffIdentity: `sha256:${"d".repeat(64)}`,
      fileCount: 1,
    },
    hygienePasses: {
      noComments: { status: "done", headSha: HEAD, commentReview: commentProof({ headSha: HEAD }) },
      simplify: { status: "done", headSha: HEAD },
    },
    startPhase: "OPEN_PR",
    graph: { OPEN_PR: ["DONE"], DONE: [] },
  });
  const directory = mkdtempSync(join(tmpdir(), "github-delivery-routed-intent-"));
  const checkpoint = join(directory, "controller.json");
  writeDeliveryWorkflowCheckpoint(checkpoint, controller.snapshot());
  lockCreatePrPublicationPlanCheckpoint({ path: checkpoint, plan: publicationPlan(checkpoint) });
  return { directory, checkpoint };
}

function manualWorkflowIntentAuthorization(mode) {
  const { directory, checkpoint } = createCheckpoint();
  const requestPath = join(directory, "request.json");
  writeFileSync(requestPath, `${JSON.stringify(createPrRequest(), null, 2)}\n`, "utf8");
  const result = spawnSync(
    process.execPath,
    [
      DELIVERY_CONTROLLER,
      "authorize-mutation",
      checkpoint,
      "--request",
      requestPath,
      "--workflow-intent",
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        GITHUB_DELIVERY_AUTHORITY_MODE: mode,
      },
    },
  );
  return { directory, result };
}

test("create-pr-for-issue automatically binds routed create_pr intent to the exact operation", () => {
  const { directory, checkpoint } = createCheckpoint();
  try {
    const request = createPrRequest();
    assert.deepEqual(
      mutationExecutionContextFromCheckpoint({ path: checkpoint, request }),
      {
        trustedWorkflowIntent: true,
        trustedExactTextConfirmation: false,
      },
    );
    assert.deepEqual(
      mutationExecutionContextFromCheckpoint({ path: checkpoint, request }),
      {
        trustedWorkflowIntent: true,
        trustedExactTextConfirmation: false,
      },
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("Protection Off executes the routed create_pr document without Authority-host authorization", () => {
  const { directory, checkpoint } = createCheckpoint();
  let authorityCalls = 0;
  let executionCalls = 0;
  try {
    const request = createPrRequest();
    const result = executeMutationDocument({
      document: request,
      execute: true,
      env: {
        ...process.env,
        GITHUB_DELIVERY_AUTHORITY_MODE: "off",
      },
      dependencies: {
        executionContextForRequest(currentRequest) {
          return mutationExecutionContextFromCheckpoint({
            path: checkpoint,
            request: currentRequest,
          });
        },
        authorizeBatchSync() {
          authorityCalls += 1;
          throw new Error("Authority host must not be called in Protection Off");
        },
        executeMutationWithAuthority(options) {
          executionCalls += 1;
          assert.equal(options.trustedWorkflowIntent, true);
          assert.equal(options.env.GITHUB_DELIVERY_AUTHORITY_MODE, "off");
          return {
            action: options.request.action,
            request: options.request,
            status: "succeeded",
            authority: {
              verified: false,
              provenance: "authority_disabled_by_user",
            },
          };
        },
      },
    });
    assert.equal(authorityCalls, 0);
    assert.equal(executionCalls, 1);
    assert.equal(result.status, "succeeded");
    assert.equal(result.authority.verified, false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("routed create_pr intent cannot be rebound even if the publication lock is tampered", () => {
  const { directory, checkpoint } = createCheckpoint();
  try {
    mutationExecutionContextFromCheckpoint({
      path: checkpoint,
      request: createPrRequest(),
    });

    const snapshot = readDeliveryWorkflowCheckpoint(checkpoint);
    snapshot.publicationPlan = createPrPublicationPlanLock(
      publicationPlan(checkpoint, { title: "Different effect" }),
      { headSha: HEAD },
    );
    writeDeliveryWorkflowCheckpoint(checkpoint, snapshot);

    assert.throws(
      () => mutationExecutionContextFromCheckpoint({
        path: checkpoint,
        request: createPrRequest({ title: "Different effect" }),
      }),
      /mutation_workflow_intent_operation_mismatch/,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("caller-controlled explicitInstruction remains non-authoritative without controller context", () => {
  assert.deepEqual(
    mutationExecutionContextFromCheckpoint({
      path: null,
      request: createPrRequest({ explicitInstruction: true }),
    }),
    {
      trustedWorkflowIntent: false,
      trustedExactTextConfirmation: false,
    },
  );
});

test("Protection Off rejects model-callable manual workflow-intent authorization", () => {
  const { directory, result } = manualWorkflowIntentAuthorization("off");
  try {
    assert.equal(result.status, 2);
    assert.match(result.stderr, /mutation_workflow_intent_is_controller_owned/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("protected modes retain manual workflow-intent compatibility behind trusted authority", () => {
  const { directory, result } = manualWorkflowIntentAuthorization("high-assurance");
  try {
    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.equal(output.result.trustedWorkflowIntent, true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
