import { nativeStackShipGateUnknowns } from "./merge-stack-policy.mjs";
import { nativeStackUnknowns } from "./native-stack-policy.mjs";
import { runtimeGate } from "./runtime-gate.mjs";

const UNDERSTOOD_ACTIVE_RULE_TYPES = new Set([
  "deletion",
  "non_fast_forward",
  "pull_request",
  "required_status_checks",
  "merge_queue",
]);

const MERGE_STATES_READY = new Set(["CLEAN", "UNSTABLE", "HAS_HOOKS"]);
const MERGE_STATES_WAKE = new Set(["DIRTY", "BEHIND", "CONFLICTING"]);

function applyMergeStateUnknowns(snapshot, unknowns, { localEvidenceActive = false } = {}) {
  const mergeStateStatus = String(
    snapshot?.evidence?.pullRequest?.mergeStateStatus || "",
  ).toUpperCase();
  if (mergeStateStatus === "BLOCKED") {
    // With valid local evidence the remote check conclusion is intentionally
    // waived, so GitHub's derived BLOCKED state is not independent evidence.
    if (!localEvidenceActive) unknowns.push("policy:github_merge_state_blocked");
    return;
  }
  if (
    MERGE_STATES_READY.has(mergeStateStatus) ||
    MERGE_STATES_WAKE.has(mergeStateStatus)
  ) {
    return;
  }
  unknowns.push("policy:github_merge_state_unknown");
}

function blockerValue(componentName, blocker) {
  if (typeof blocker === "string") return `${componentName}:${blocker}`;
  const reason = blocker?.reason || "blocked";
  const key = blocker?.key || blocker?.id || null;
  return key
    ? `${componentName}:${reason}:${key}`
    : `${componentName}:${reason}`;
}

function unknownValue(componentName, unknown) {
  if (typeof unknown === "string") return `${componentName}:${unknown}`;
  const reason = unknown?.reason || unknown?.source || "unknown";
  return `${componentName}:${reason}`;
}

function componentSummary(component) {
  return {
    decision: component?.decision || "unknown",
    complete: component?.complete === true,
    blockerCount: Array.isArray(component?.blockers)
      ? component.blockers.length
      : 0,
    unknownCount: Array.isArray(component?.unknowns)
      ? component.unknowns.length
      : 0,
  };
}

function unsupportedActiveRuleTypes(snapshot) {
  const rules = snapshot?.evidence?.activeRules;
  if (!Array.isArray(rules)) return [];
  return [...new Set(
    rules
      .map((rule) => String(rule?.type || "").trim())
      .filter((type) => type && !UNDERSTOOD_ACTIVE_RULE_TYPES.has(type)),
  )].sort();
}

export function combineShipGateResults({
  snapshot,
  mutationProfile,
  requiredChecks,
  baseHealth,
  reviewPolicy,
  reviewThreads,
  wake,
  codeowners,
} = {}) {
  const authoritative = {
    requiredChecks,
    baseHealth,
    reviewPolicy,
    reviewThreads,
    wake,
  };
  // Only an explicit pair of null policies proves that neither endpoint opted in.
  authoritative.runtime = runtimeGate({
    repository: snapshot?.repo, headSha: snapshot?.headOid,
    baseSha: snapshot?.evidence?.captureBoundary?.baseOid ?? snapshot?.baseOid,
    files: snapshot?.evidence?.changedFiles, policies: snapshot?.evidence?.runtimePolicies,
    changedCount: snapshot?.evidence?.pullRequest?.changedFiles,
  });
  const blockers = [];
  const unknowns = [];
  const localEvidenceActive =
    requiredChecks?.evidenceMode === "local" &&
    requiredChecks?.localEvidence?.valid === true;

  for (const [name, component] of Object.entries(authoritative)) {
    if (localEvidenceActive && name === "baseHealth") continue;
    for (const blocker of component?.blockers || []) {
      blockers.push(blockerValue(name, blocker));
    }
    for (const unknown of component?.unknowns || []) {
      unknowns.push(unknownValue(name, unknown));
    }
    if (component?.decision === "blocked" && !(component?.blockers || []).length) {
      blockers.push(`${name}:blocked`);
    }
    if (
      (component?.decision === "unknown" || component?.complete !== true) &&
      !(component?.unknowns || []).length
    ) {
      unknowns.push(`${name}:incomplete`);
    }
  }

  for (const type of unsupportedActiveRuleTypes(snapshot)) {
    unknowns.push(`policy:unsupported_active_ruleset_rule:${type}`);
  }

  for (const unknown of nativeStackUnknowns(snapshot, requiredChecks)) {
    unknowns.push(unknown);
  }

  applyMergeStateUnknowns(snapshot, unknowns, { localEvidenceActive });
  unknowns.push(...nativeStackShipGateUnknowns(snapshot));

  const mergeQueueEnabled = reviewPolicy?.mergeQueue?.enabled === true;
  const mergeGroupCoverage = reviewPolicy?.mergeGroupWorkflowCoverage || null;
  if (
    mergeQueueEnabled &&
    mergeGroupCoverage?.requiredCheckWorkflowMappingComplete !== true
  ) {
    unknowns.push("reviewPolicy:merge_group_required_check_mapping_unverified");
  }

  const advisories = [];
  if (codeowners?.complete !== true) {
    advisories.push({
      code: "codeowners_incomplete",
      message: "Advisory CODEOWNERS evidence is incomplete.",
    });
  }
  if ((codeowners?.codeownersErrors || []).length) {
    advisories.push({
      code: "codeowners_parse_errors",
      count: codeowners.codeownersErrors.length,
      message: "GitHub reported CODEOWNERS parse errors.",
    });
  }
  const workflowWarning = mergeGroupCoverage?.warning;
  if (workflowWarning) {
    advisories.push({
      code: "merge_group_workflow_warning",
      message: workflowWarning,
    });
  }
  if (
    mergeQueueEnabled &&
    mergeGroupCoverage?.requiredCheckWorkflowMappingComplete !== true
  ) {
    advisories.push({
      code: "merge_group_required_check_mapping_unverified",
      message:
        "Merge queue readiness is fail-closed until every required GitHub Actions check is mapped to a producing workflow with merge_group coverage.",
    });
  }
  if ((baseHealth?.baseOnlyFailures || []).length) {
    advisories.push({
      code: "base_only_failures",
      count: baseHealth.baseOnlyFailures.length,
      message:
        "The base tip has failures that are not present on this PR head; track them separately without expanding this PR.",
    });
  }
  if ((baseHealth?.sharedFailures || []).length) {
    advisories.push({
      code: "base_preexisting_failures",
      count: baseHealth.sharedFailures.length,
      message:
        "The same failures are present on the base tip. They may block merging, but they do not automatically belong in this PR's implementation scope.",
    });
  }
  if (localEvidenceActive) {
    advisories.push({
      code: "remote_checks_waived_by_local_evidence",
      message:
        "Remote required checks were waived by an explicit per-repository local evidence mode; the bound local receipt is the authoritative check evidence.",
      remoteDecision: requiredChecks?.remoteObserved?.decision || "unknown",
      remoteBlockerCount: (requiredChecks?.remoteObserved?.blockers || []).length,
    });
  }

  const uniqueBlockers = [...new Set(blockers)];
  const uniqueUnknowns = [...new Set(unknowns)];
  const decision = uniqueBlockers.length
    ? "blocked"
    : uniqueUnknowns.length
      ? "unknown"
      : "ready";

  return {
    schemaVersion: 1,
    kind: "github-delivery/ship-gate-decision",
    snapshotId: snapshot?.snapshotId || null,
    repo: snapshot?.repo || null,
    pr: snapshot?.pr || null,
    headOid: snapshot?.headOid || null,
    authoritativeCheckSha:
      requiredChecks?.authoritativeCheckSha || requiredChecks?.sha || snapshot?.headOid || null,
    authoritativeCheckReason: requiredChecks?.authoritativeCheckReason || null,
    url: snapshot?.evidence?.pullRequest?.url || null,
    mutationMode: mutationProfile?.mode || "read-only",
    mutationProfile: mutationProfile || null,
    decision,
    ready: decision === "ready",
    blocked: decision === "blocked",
    unknown: decision === "unknown",
    complete: uniqueUnknowns.length === 0,
    blockers: uniqueBlockers,
    unknowns: uniqueUnknowns,
    evidenceMode: requiredChecks?.evidenceMode || "remote",
    remoteChecksWaived: localEvidenceActive,
    localEvidence: requiredChecks?.localEvidence || null,
    advisories,
    components: {
      ...(authoritative.runtime?.required ? { runtime: authoritative.runtime } : {}),
      requiredChecks: {
        ...componentSummary(requiredChecks),
        sha: requiredChecks?.authoritativeCheckSha || requiredChecks?.sha || null,
        reason: requiredChecks?.authoritativeCheckReason || null,
        evidenceMode: requiredChecks?.evidenceMode || "remote",
      },
      baseHealth: {
        ...componentSummary(baseHealth),
        baseOid: baseHealth?.baseOid || null,
        comparisonRequired: baseHealth?.comparisonRequired === true,
        sharedFailureCount: (baseHealth?.sharedFailures || []).length,
        prOnlyFailureCount: (baseHealth?.prOnlyFailures || []).length,
        unknownFailureCount: (baseHealth?.unknownFailures || []).length,
        baseOnlyFailureCount: (baseHealth?.baseOnlyFailures || []).length,
        scopeRecommendation: baseHealth?.scopeRecommendation || "investigate",
      },
      reviewPolicy: componentSummary(reviewPolicy),
      reviewThreads: componentSummary(reviewThreads),
      wake: componentSummary(wake),
      codeowners: {
        decision: codeowners?.decision || "unknown",
        complete: codeowners?.complete === true,
        authority: "advisory",
        ownerCount: (codeowners?.ownersUnion || []).length,
        errorCount: (codeowners?.codeownersErrors || []).length,
      },
    },
  };
}
