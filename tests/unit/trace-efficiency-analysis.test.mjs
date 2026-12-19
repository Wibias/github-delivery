import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { main } from "../../scripts/github-delivery-cli.mjs";
import { createAgentDebugTraceRecorder } from "../../scripts/lib/agent-debug-trace.mjs";
import { normalizeGrokDebugTraceEvent } from "../../scripts/lib/grok-debug-trace.mjs";
import {
  analyzeTraceEvents,
  analyzeTraceStream,
  parseTraceJsonl,
  renderTraceAnalysis,
} from "../../scripts/lib/trace-analyze.mjs";
import { tempFixture } from "../helpers/temp-fixture.mjs";

function readEvents(path) {
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function captureStream() {
  let value = "";
  return {
    stream: { write(chunk) { value += String(chunk); } },
    text: () => value,
  };
}

test("trace diagnostics fingerprint tool payloads without persisting raw values", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "gd-trace-fingerprint-"));
  try {
    const recorder = createAgentDebugTraceRecorder({
      provider: "grok",
      env: { GITHUB_DELIVERY_DEBUG_TRACE: "1" },
      stateDir,
      now: () => new Date("2026-11-01T22:11:15.000Z"),
      pid: 13600,
      idSalt: "stable-test-salt",
    });

    assert.equal(typeof recorder.diagnostics?.toolInput, "function");
    assert.equal(typeof recorder.diagnostics?.toolResult, "function");

    const first = normalizeGrokDebugTraceEvent({
      type: "assistant",
      session_id: "session-1",
      message: {
        id: "turn-1",
        content: [{
          type: "tool_use",
          id: "call-1",
          name: "read_file",
          input: { path: "C:/private/repository/secret.js", offset: 0 },
        }],
      },
    }, recorder.diagnostics);
    const second = normalizeGrokDebugTraceEvent({
      type: "assistant",
      session_id: "session-1",
      message: {
        id: "turn-2",
        content: [{
          type: "tool_use",
          id: "call-2",
          name: "read_file",
          input: { path: "C:/private/repository/secret.js", offset: 100 },
        }],
      },
    }, recorder.diagnostics);
    const completed = normalizeGrokDebugTraceEvent({
      type: "user",
      session_id: "session-1",
      message: {
        id: "turn-2-result",
        content: [{
          type: "tool_result",
          tool_use_id: "call-2",
          content: "TOP SECRET RESULT BODY",
        }],
      },
    }, recorder.diagnostics);

    for (const event of [...first, ...second, ...completed]) recorder.record(event);
    recorder.close();

    const events = readEvents(recorder.path).filter((event) => event.type !== "trace_metadata");
    assert.equal(events.length, 3);
    assert.match(events[0].argumentFingerprint, /^fp:[a-f0-9]{32}$/);
    assert.match(events[0].targetFingerprint, /^fp:[a-f0-9]{32}$/);
    assert.notEqual(events[0].argumentFingerprint, events[1].argumentFingerprint);
    assert.equal(events[0].targetFingerprint, events[1].targetFingerprint);
    assert.match(events[2].resultFingerprint, /^fp:[a-f0-9]{32}$/);
    assert.equal(events[2].resultBytes, Buffer.byteLength(JSON.stringify("TOP SECRET RESULT BODY")));
    assert.equal(events[2].resultTokenEstimate, Math.ceil(events[2].resultBytes / 4));
    assert.equal(events[0].turnSequence, 1);
    assert.equal(events[1].turnSequence, 2);

    const persisted = JSON.stringify(events);
    assert.doesNotMatch(persisted, /private\/repository|secret\.js|TOP SECRET RESULT BODY/i);
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test("trace analyzer exposes duplicate discovery, verification tail, polling, and context churn", () => {
  const base = Date.parse("2026-11-01T22:00:00.000Z");
  const at = (seconds) => new Date(base + seconds * 1000).toISOString();
  const events = [
    { type: "trace_metadata", provider: "grok", timestamp: at(0) },
    { type: "item_started", provider: "grok", timestamp: at(1), turnId: "id:t1", itemId: "id:1", itemType: "grep", argumentFingerprint: "fp:a", targetFingerprint: "fp:x" },
    { type: "item_completed", provider: "grok", timestamp: at(2), itemId: "id:1", outcome: "succeeded", resultFingerprint: "fp:r1", resultBytes: 4000, resultTokenEstimate: 1000 },
    { type: "item_started", provider: "grok", timestamp: at(5), turnId: "id:t2", itemId: "id:2", itemType: "grep", argumentFingerprint: "fp:a", targetFingerprint: "fp:x" },
    { type: "item_completed", provider: "grok", timestamp: at(6), itemId: "id:2", outcome: "succeeded", resultFingerprint: "fp:r1", resultBytes: 4000, resultTokenEstimate: 1000 },
    { type: "item_started", provider: "grok", timestamp: at(9), turnId: "id:t3", itemId: "id:3", itemType: "read_file", argumentFingerprint: "fp:b", targetFingerprint: "fp:y" },
    { type: "item_completed", provider: "grok", timestamp: at(10), itemId: "id:3", outcome: "succeeded", resultFingerprint: "fp:r2", resultBytes: 8000, resultTokenEstimate: 2000 },
    { type: "item_started", provider: "grok", timestamp: at(20), turnId: "id:t4", itemId: "id:4", itemType: "search_replace", argumentFingerprint: "fp:c", targetFingerprint: "fp:z" },
    { type: "item_completed", provider: "grok", timestamp: at(21), itemId: "id:4", outcome: "succeeded" },
    { type: "item_started", provider: "grok", timestamp: at(30), turnId: "id:t5", itemId: "id:5", itemType: "get_command_or_subagent_output" },
    { type: "item_completed", provider: "grok", timestamp: at(31), itemId: "id:5", outcome: "succeeded" },
    { type: "item_started", provider: "grok", timestamp: at(40), turnId: "id:t6", itemId: "id:6", itemType: "get_command_or_subagent_output" },
    { type: "item_completed", provider: "grok", timestamp: at(41), itemId: "id:6", outcome: "succeeded" },
    { type: "item_started", provider: "grok", timestamp: at(50), turnId: "id:t7", itemId: "id:7", itemType: "get_command_or_subagent_output" },
    { type: "item_completed", provider: "grok", timestamp: at(51), itemId: "id:7", outcome: "succeeded" },
    { type: "item_started", provider: "grok", timestamp: at(60), turnId: "id:t8", itemId: "id:8", itemType: "get_command_or_subagent_output" },
    { type: "item_completed", provider: "grok", timestamp: at(61), itemId: "id:8", outcome: "succeeded" },
    { type: "item_started", provider: "grok", timestamp: at(70), turnId: "id:t9", itemId: "id:9", itemType: "run_terminal_command" },
    { type: "item_completed", provider: "grok", timestamp: at(71), itemId: "id:9", outcome: "succeeded" },
    { type: "turn_completed", provider: "grok", timestamp: at(100), usageScope: "invocation", usage: { inputTokens: 470816, cachedInputTokens: 13994240, outputTokens: 93466 } },
  ];

  const analysis = analyzeTraceEvents(events);
  assert.equal(analysis.toolCalls, 9);
  assert.equal(analysis.failedToolCalls, 0);
  assert.equal(analysis.duplicateArgumentCalls, 1);
  assert.equal(analysis.duplicateResultCalls, 1);
  assert.equal(analysis.repeatedTargetCalls, 1);
  assert.equal(analysis.pollingCalls, 4);
  assert.equal(analysis.serialDiscoveryChains, 1);
  assert.equal(analysis.postFinalMutation.toolCalls, 5);
  assert.equal(analysis.postFinalMutation.mutations, 0);
  assert.equal(analysis.usage.inputTokens, 470816);
  assert.equal(analysis.usage.cachedInputTokens, 13994240);
  assert.equal(analysis.usage.outputTokens, 93466);
  assert(analysis.flags.some((flag) => flag.code === "context_churn" && flag.level === "HIGH"));
  assert(analysis.flags.some((flag) => flag.code === "serial_discovery"));
  assert(analysis.flags.some((flag) => flag.code === "subagent_polling"));

  const rendered = renderTraceAnalysis(analysis);
  assert.match(rendered, /Potential duplicate calls\s+1/);
  assert.match(rendered, /Post-final-edit work/);
  assert.match(rendered, /HIGH\s+context churn/);
});

test("trace errors name the physical line without exposing trace content or partial results", async () => {
  const data = '{}\r\n\r\n  \r\nprivate-trace-value';
  const error = { message: "invalid_trace_jsonl_line:4" };
  assert.throws(() => parseTraceJsonl(data), error);
  const path = join(tempFixture("gd-trace-invalid-"), "invalid.jsonl");
  writeFileSync(path, data);
  const output = captureStream();
  await assert.rejects(main(["trace-analyze", path, "--json"], { stdout: output.stream }), error);
  assert.equal(output.text(), "");
});

test("stream analysis agrees with batch analysis across every UTF-8 byte boundary", async () => {
  const start = { type: "item_started", itemType: "read_file", targetFingerprint: "測試" };
  const input = [JSON.stringify(start), "", JSON.stringify(start)].join("\r\n");
  const bytes = Array.from(Buffer.from(input), (byte) => Buffer.from([byte]));
  const streamed = await analyzeTraceStream(Readable.from(bytes, { objectMode: false }));
  assert.deepEqual(streamed, analyzeTraceEvents([start, start]));
});

test("trace-analyze accepts piped UTF-8 JSONL, including split lines, CRLF and no trailing newline", () => {
  const cli = fileURLToPath(new URL("../../scripts/github-delivery-cli.mjs", import.meta.url));
  const first = { type: "item_started", itemType: "read_file", targetFingerprint: "fp:a" };
  const input = [
    "\uFEFF" + JSON.stringify({ type: "trace_metadata", padding: "界".repeat(30000) }),
    "",
    JSON.stringify(first),
    JSON.stringify(first),
    JSON.stringify({ type: "item_completed", outcome: "failed" }),
  ].join("\r\n");
  const run = spawnSync(process.execPath, [cli, "trace-analyze", "-", "--json"], {
    input, encoding: "utf8", windowsHide: true, timeout: 15000,
  });
  assert.equal(run.status, 0, run.stderr);
  const report = JSON.parse(run.stdout);
  assert.equal(report.toolCalls, 2);
  assert.equal(report.repeatedTargetCalls, 1);
  assert.equal(report.failedToolCalls, 1);
});

test("trace-analyze --help explains local input without opening a trace or starting setup", async () => {
  const output = captureStream();
  const result = await main(["trace-analyze", "--help"], { stdout: output.stream });
  assert.equal(result.action, "help");
  assert.match(output.text(), /trace-analyze/);
  assert.match(output.text(), /stdin/i);
});

test("post-edit tool calls follow event order even within the same millisecond", () => {
  const time = "2026-11-02T09:00:00.000Z";
  const start = (itemType) => ({ type: "item_started", timestamp: time, itemType });
  const report = analyzeTraceEvents([
    start("fileChange"), start("read_file"), start("fileChange"), start("grep"),
    { type: "turn_completed", usage: { outputTokens: 7 } },
    { type: "turn_completed", usage: { outputTokens: 12 }, usageScope: "invocation" },
    { type: "turn_completed", usage: { outputTokens: 14 }, usageScope: "invocation" },
  ]);
  assert.deepEqual(report.postFinalMutation, { durationMs: 0, toolCalls: 1, mutations: 0 });
  assert.deepEqual(report.usage, { outputTokens: 14 });
});

test("github-delivery trace-analyze renders a local JSONL trace without invoking bootstrap", async () => {
  const root = mkdtempSync(join(tmpdir(), "gd-trace-analyze-cli-"));
  try {
    const path = join(root, "trace.jsonl");
    writeFileSync(path, [
      JSON.stringify({ type: "trace_metadata", provider: "grok", timestamp: "2026-11-01T22:00:00.000Z" }),
      JSON.stringify({ type: "item_started", provider: "grok", timestamp: "2026-11-01T22:00:01.000Z", turnId: "id:t1", itemId: "id:i1", itemType: "read_file" }),
      JSON.stringify({ type: "item_completed", provider: "grok", timestamp: "2026-11-01T22:00:02.000Z", itemId: "id:i1", outcome: "succeeded" }),
    ].join("\n") + "\n");

    const output = captureStream();
    let bootstrapCalled = false;
    const result = await main(["trace-analyze", path], {
      stdout: output.stream,
      runBootstrap: async () => {
        bootstrapCalled = true;
        throw new Error("bootstrap must not run for trace-analyze");
      },
    });

    assert.equal(bootstrapCalled, false);
    assert.equal(result.action, "trace-analyze");
    assert.equal(result.analysis.toolCalls, 1);
    assert.match(output.text(), /Trace efficiency analysis/);
    assert.match(output.text(), /Tool calls\s+1/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
