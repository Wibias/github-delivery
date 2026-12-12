#!/usr/bin/env node
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { bootstrapLocalPrWorkflow } from "./lib/workflow-bootstrap.mjs";
import { buildExecutionWorkflowPacket } from "./lib/workflow-execution-contract.mjs";

const LOCAL_PR_WORKFLOW = "create-pr-from-local-work";
const USAGE =
  "Usage: node scripts/workflow-brief.mjs WORKFLOW [--full] [--root ROOT] [--conditional MODULE ...] [--repo OWNER/REPO --head SHA [--base SHA]]";
const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
  const workflow = argv[0];
  if (!workflow) throw new Error(USAGE);
  let root = DEFAULT_ROOT;
  let full = false;
  let repo = null;
  let headSha = null;
  let baseSha = null;
  const activeConditionalModules = [];
  for (let index = 1; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === "--full") {
      full = true;
    } else if (value === "--root") {
      root = argv[++index];
      if (!root) throw new Error("--root requires a path");
    } else if (value === "--conditional") {
      const module = argv[++index];
      if (!module) throw new Error("--conditional requires a module name");
      activeConditionalModules.push(module);
    } else if (value === "--repo") {
      repo = argv[++index];
      if (!repo) throw new Error("--repo requires OWNER/REPO");
    } else if (value === "--head") {
      headSha = argv[++index];
      if (!headSha) throw new Error("--head requires a SHA");
    } else if (value === "--base") {
      baseSha = argv[++index];
      if (!baseSha) throw new Error("--base requires a SHA");
    } else {
      throw new Error(`Unknown option: ${value}\n${USAGE}`);
    }
  }
  return {
    workflow,
    full,
    root: resolve(root),
    activeConditionalModules,
    repo,
    headSha,
    baseSha,
  };
}

function compactLocalPacket(packet) {
  const { checkpointPath, reused, snapshot } = packet.controller;
  const commands = {
    ROUTE: ["delivery-controller.mjs transition <checkpoint> PREFLIGHT"],
    PREFLIGHT: ["Resolve repository, target branch, local status and exact candidate scope.", "delivery-controller.mjs transition <checkpoint> LOCAL_VERIFY"],
    LOCAL_VERIFY: ["Run candidate tests and create-pr-hygiene.mjs prepare/finalize.", "delivery-controller.mjs transition <checkpoint> PREOPEN_GATE"],
    PREOPEN_GATE: ["pre-open-gate.mjs OWNER/REPO TARGET_BRANCH HEAD_SHA --compact --checkpoint <checkpoint> --output <summary.json>", "If blocked on reviews: pre-open-review-evidence.mjs --summary <summary.json> --template --output <review.json>"],
    OPEN_PR: ["create-pr-publication-plan.mjs --input <input.json> --output <plan.json>", "github-mutate.mjs --request <plan.json> --checkpoint <checkpoint> --execute"],
  };
  return {
    ...packet,
    documents: packet.documents.map(({ path, sha256 }) => ({ path, sha256 })),
    controller: {
      checkpointPath,
      reused,
      snapshot: {
        repo: snapshot.repo,
        baseSha: snapshot.baseSha,
        headSha: snapshot.headSha,
        phase: snapshot.phase,
        nextAction: snapshot.nextAction,
        blockers: snapshot.blockers,
        usage: snapshot.usage,
        preOpenDecision: snapshot.preOpenGate?.decision ?? null,
        preOpenBase: snapshot.preOpenGate?.baseRef ?? null,
        publication: Object.keys(snapshot.publicationReceipts),
      },
    },
    commands: snapshot.phase === "OPEN_PR" && snapshot.publicationPlan
      ? commands.OPEN_PR.slice(1)
      : commands[snapshot.phase] ?? [],
    guidance: [
      "Use the existing workflow reference and only policy needed at the current decision. --full restores the complete packet.",
      "Use the GitHub target branch (main), not its SHA or tracking ref, in publication inputs. A missing remote head uses the string absent.",
      "Use the gate's remaining worklist, never fill outcomes from a template. Never edit a controller checkpoint by hand.",
      "Report measured usage at phase boundaries with delivery-controller.mjs usage <checkpoint> --compact. On an interrupt, use this exact brief to resume; do not loop." ,
    ],
  };
}

try {
  const args = parseArgs(process.argv.slice(2));
  const packet = buildExecutionWorkflowPacket(args);
  if (args.workflow === LOCAL_PR_WORKFLOW) {
    if (!args.repo || !args.headSha) {
      throw new Error("create-pr-from-local-work requires --repo and --head");
    }
    packet.controller = bootstrapLocalPrWorkflow({
      repo: args.repo,
      headSha: args.headSha,
      baseSha: args.baseSha,
    });
  } else if (args.repo || args.headSha || args.baseSha) {
    throw new Error("--repo, --head, and --base are only supported by create-pr-from-local-work");
  }
  const output = args.workflow === LOCAL_PR_WORKFLOW && !args.full ? compactLocalPacket(packet) : packet;
  process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
} catch (error) {
  console.error(String(error?.message || error));
  process.exitCode = 2;
}
