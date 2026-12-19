const DISCOVERY_TYPES = new Set([
  "grep",
  "read_file",
  "search",
  "search_files",
  "find",
  "find_in_files",
  "glob",
  "list_dir",
  "list_files",
  "code_search",
  "webSearch",
]);
const MUTATION_TYPES = new Set([
  "search_replace",
  "write_file",
  "create_file",
  "delete_file",
  "apply_patch",
  "edit_file",
  "multi_edit",
  "replace_file",
  "insert",
  "fileChange",
]);
const POLLING_TYPES = new Set(["get_command_or_subagent_output"]);
const USAGE_KEYS = [
  "inputTokens",
  "cachedInputTokens",
  "cacheCreationInputTokens",
  "outputTokens",
  "reasoningTokens",
  "totalTokens",
];

function fingerprintCounter() {
  const seen = new Set();
  return {
    calls: 0,
    record(value) {
      if (typeof value !== "string" || !value) return;
      this.calls += 1;
      seen.add(value);
    },
    get duplicates() { return this.calls - seen.size; },
  };
}

function timeMs(event) {
  const value = Date.parse(event?.timestamp || "");
  return Number.isFinite(value) ? value : null;
}

function addUsage(target, source) {
  if (!source || typeof source !== "object") return;
  for (const key of USAGE_KEYS) {
    if (Number.isFinite(source[key]) && source[key] >= 0) {
      target[key] = (target[key] || 0) + Math.round(source[key]);
    }
  }
}

function isMutation(event) {
  return MUTATION_TYPES.has(event?.itemType) || event?.toolEffect === "state-change";
}

function flag(code, level, label, detail = null) {
  return { code, level, label, ...(detail ? { detail } : {}) };
}

function createTraceAnalyzer() {
  const args = fingerprintCounter();
  const targets = fingerprintCounter();
  const results = fingerprintCounter();
  const turns = new Set();
  const turnUsage = {};
  let invocationUsage = null;
  let firstTime = null;
  let lastTime = null;
  let previousDiscoveryTime = null;
  let lastMutationTime = null;
  let lastMutationCall = 0;
  let toolCalls = 0;
  let failedToolCalls = 0;
  let pollingCalls = 0;
  let publicationAttempts = 0;
  let serialChains = 0;

  function recordDiscovery(event, timestamp) {
    const discovery = DISCOVERY_TYPES.has(event.itemType);
    if (!discovery || previousDiscoveryTime === null || timestamp === null
      || timestamp < previousDiscoveryTime || timestamp - previousDiscoveryTime > 15_000) {
      turns.clear();
    }
    previousDiscoveryTime = discovery ? timestamp : null;
    if (!discovery || !event.turnId || turns.size === 3) return;
    turns.add(event.turnId);
    if (turns.size === 3) serialChains += 1;
  }

  function record(event) {
    if (!event || typeof event !== "object") return;
    const timestamp = timeMs(event);
    if (timestamp !== null) {
      firstTime ??= timestamp;
      lastTime = timestamp;
    }

    if (event.type === "item_started") {
      toolCalls += 1;
      args.record(event.argumentFingerprint);
      targets.record(event.targetFingerprint);
      if (POLLING_TYPES.has(event.itemType)) pollingCalls += 1;
      if (event.publicationAction === "pr_create") publicationAttempts += 1;
      recordDiscovery(event, timestamp);
      if (isMutation(event)) {
        lastMutationTime = timestamp;
        lastMutationCall = toolCalls;
      }
    } else if (event.type === "item_completed") {
      results.record(event.resultFingerprint);
      if (event.outcome === "failed") failedToolCalls += 1;
    } else if (event.type === "turn_completed" && event.usage) {
      if (event.usageScope === "invocation") {
        invocationUsage = {};
        addUsage(invocationUsage, event.usage);
      } else {
        addUsage(turnUsage, event.usage);
      }
    }
  }

  function finish() {
    // Events can share a timestamp. File order determines which calls followed the last edit.
    const postFinalMutation = {
      durationMs: lastMutationTime === null ? 0 : Math.max(0, lastTime - lastMutationTime),
      toolCalls: lastMutationCall ? toolCalls - lastMutationCall : 0,
      mutations: 0,
    };
    const usage = invocationUsage ?? turnUsage;
    return {
      durationMs: firstTime === null ? 0 : Math.max(0, lastTime - firstTime),
      toolCalls,
      failedToolCalls,
      duplicateArgumentCalls: args.duplicates,
      duplicateResultCalls: results.duplicates,
      targetFingerprintCalls: targets.calls,
      repeatedTargetCalls: targets.calls ? targets.duplicates : null,
      pollingCalls,
      publicationAttempts,
      serialDiscoveryChains: serialChains,
      postFinalMutation,
      usage,
      flags: traceFlags(usage, serialChains, pollingCalls, postFinalMutation),
    };
  }

  return { record, finish };
}

export function analyzeTraceEvents(events = []) {
  const analyzer = createTraceAnalyzer();
  if (Array.isArray(events)) {
    for (const event of events) analyzer.record(event);
  }
  return analyzer.finish();
}

function traceFlags(usage, serialChains, pollingCalls, postFinalMutation) {
  const flags = [];
  const inputTokens = usage.inputTokens || 0;
  const cachedTokens = usage.cachedInputTokens || 0;
  const churnRatio = inputTokens > 0 ? cachedTokens / inputTokens : 0;
  if (churnRatio >= 10) {
    flags.push(flag(
      "context_churn",
      "HIGH",
      "context churn",
      `${churnRatio.toFixed(1)}x cached/fresh input`,
    ));
  } else if (churnRatio >= 3) {
    flags.push(flag(
      "context_churn",
      "MED",
      "context churn",
      `${churnRatio.toFixed(1)}x cached/fresh input`,
    ));
  }
  if (serialChains > 0) {
    flags.push(flag(
      "serial_discovery",
      serialChains >= 3 ? "HIGH" : "MED",
      "serial discovery",
    ));
  }
  if (pollingCalls >= 4) {
    flags.push(flag("subagent_polling", "MED", "subagent polling"));
  } else if (pollingCalls >= 2) {
    flags.push(flag("subagent_polling", "LOW", "subagent polling"));
  }
  if (
    postFinalMutation.toolCalls >= 5
    && postFinalMutation.mutations === 0
    && postFinalMutation.durationMs >= 60_000
  ) {
    flags.push(flag("verification_tail", "MED", "verification tail"));
  }

  return flags;
}

function formatDuration(ms) {
  const seconds = Math.round((ms || 0) / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${minutes}m ${String(rest).padStart(2, "0")}s`;
}

function row(label, value) {
  return `${label.padEnd(28)} ${value}\n`;
}

export function renderTraceAnalysis(analysis) {
  let output = "Trace efficiency analysis\n\n";
  output += row("Duration", formatDuration(analysis.durationMs));
  output += row("Tool calls", analysis.toolCalls);
  output += row("Failed tool calls", analysis.failedToolCalls);
  output += row("Potential duplicate calls", analysis.duplicateArgumentCalls);
  output += row(
    "Target fingerprint coverage",
    `${analysis.targetFingerprintCalls || 0}/${analysis.toolCalls || 0} (${analysis.toolCalls > 0 ? (((analysis.targetFingerprintCalls || 0) / analysis.toolCalls) * 100).toFixed(1) : "0.0"}%)`,
  );
  output += row(
    "Repeated targets",
    analysis.repeatedTargetCalls === null
      ? "n/a (no target fingerprints)"
      : analysis.repeatedTargetCalls,
  );
  output += row("Duplicate results", analysis.duplicateResultCalls);
  output += row("PR publication attempts", analysis.publicationAttempts || 0);
  output += row("Serial discovery chains", analysis.serialDiscoveryChains);
  output += row("Polling calls", analysis.pollingCalls);
  output += "\nToken usage\n";
  output += row("Fresh input tokens", analysis.usage.inputTokens || 0);
  output += row("Cached input tokens", analysis.usage.cachedInputTokens || 0);
  output += row("Output tokens", analysis.usage.outputTokens || 0);
  output += "\nPost-final-edit work\n";
  output += row("Duration", formatDuration(analysis.postFinalMutation.durationMs));
  output += row("Tool calls", analysis.postFinalMutation.toolCalls);
  output += row("Mutations", analysis.postFinalMutation.mutations);
  output += "\nFlags\n";
  if (analysis.flags.length === 0) output += "  none\n";
  for (const entry of analysis.flags) {
    output += `  ${entry.level.padEnd(5)} ${entry.label}${entry.detail ? ` (${entry.detail})` : ""}\n`;
  }
  return output;
}

function parseTraceLine(line, number) {
  const trimmed = line.trim();
  if (!trimmed) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    // JSON.parse error messages can include private fragments of the offending line.
    throw new Error(`invalid_trace_jsonl_line:${number}`);
  }
}

export function parseTraceJsonl(value) {
  return String(value || "").split("\n")
    .map((line, index) => parseTraceLine(line, index + 1))
    .filter((event) => event !== undefined);
}

export async function analyzeTraceStream(input) {
  const analyzer = createTraceAnalyzer();
  let remainder = "";
  let number = 0;
  input.setEncoding("utf8");
  for await (const chunk of input) {
    // Split only the new chunk so very long records are not rescanned on each read.
    const lines = chunk.split("\n");
    if (lines.length === 1) {
      remainder += chunk;
      continue;
    }
    lines[0] = remainder + lines[0];
    remainder = lines.pop();
    for (const line of lines) analyzer.record(parseTraceLine(line, ++number));
  }
  if (remainder) analyzer.record(parseTraceLine(remainder, number + 1));
  return analyzer.finish();
}
