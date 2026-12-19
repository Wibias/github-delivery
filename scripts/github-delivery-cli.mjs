#!/usr/bin/env node
import { createReadStream } from "node:fs";

import { parseBootstrapArgs } from "./lib/bootstrap-cli.mjs";
import { isDirectExecution } from "./lib/direct-execution.mjs";
import {
  analyzeTraceStream,
  renderTraceAnalysis,
} from "./lib/trace-analyze.mjs";

export const HELP_TEXT = `GitHub Delivery

Usage:
  github-delivery
  github-delivery install [--target PATH]
  github-delivery setup [--target PATH]
  github-delivery start
  github-delivery autostart [on|off|status]
  github-delivery doctor [--target PATH] [--json]
  github-delivery update [--target PATH] [--apply [--replace-local-modifications]]
  github-delivery trace-analyze <trace.jsonl|-> [--json]

Bare invocation launches guided setup.
Doctor is human-readable by default. Add --json for the raw machine report.
Update is dry-run by default. Add --apply only after reviewing the plan.
To replace reviewed local changes with a verified release, use
--replace-local-modifications together with --apply. The old installation
is backed up first.
Trace analysis runs locally. Use - to read JSONL from stdin or --json for
machine-readable efficiency metrics.
`;

function value(value, fallback = "unknown") {
  if (value === null || value === undefined || value === "") return fallback;
  return String(value);
}

function normalizeWatchdogMode(value) {
  const normalized = String(value || "none").toLowerCase();
  return ["stream", "hooks"].includes(normalized) ? normalized : "none";
}

function watchdogModeFromResult(value) {
  if (typeof value === "string") return normalizeWatchdogMode(value);
  return normalizeWatchdogMode(value?.mode);
}

function loopProtectionLabel(mode) {
  if (mode === "stream") return "Full (STREAM)";
  if (mode === "hooks") return "Partial (HOOKS)";
  return "Off (NONE)";
}

function renderLoopProtection(mode, stdout, { includeInFlight = false } = {}) {
  const normalized = normalizeWatchdogMode(mode);
  stdout.write(`  Agent loops  ${loopProtectionLabel(normalized)}\n`);
  if (includeInFlight) {
    stdout.write(`  In-flight    ${normalized === "stream" ? "interrupt enabled" : "not available"}\n`);
  }
}

function renderDoctor(result, stdout) {
  const environment = result?.environment || {};
  const activation = result?.activation || {};
  const authority = result?.authorityHost || {};
  const installedVersion = result?.installed?.version || "not installed";
  const latestVersion = result?.latest?.version || "unknown";
  const integrity = result?.integrity?.ok
    ? (result.integrity.clean ? "Clean" : "Modified")
    : "Unknown";
  const legacyManifestless = result?.installed?.legacyManifestless === true;
  const activationMode = normalizeWatchdogMode(activation?.mode);

  stdout.write("GitHub Delivery Doctor\n\n");
  stdout.write("Skill\n");
  stdout.write(`  Version      ${installedVersion}\n`);
  stdout.write(`  Latest       ${latestVersion}${result?.latest?.relation ? ` (${result.latest.relation})` : ""}\n`);
  stdout.write(`  Integrity    ${integrity}\n`);
  if (result?.target) stdout.write(`  Target       ${result.target}\n`);
  if (legacyManifestless) {
    stdout.write("  Legacy       manifest missing; previous file integrity is unknown\n");
    if (["update", "already_current"].includes(result?.latest?.relation)) {
      stdout.write("  Migration    available: npx github-delivery update --apply\n");
    }
  }

  stdout.write("\nEnvironment\n");
  const nodeVersion = value(environment?.node?.version);
  stdout.write(environment?.node?.ok
    ? `  Node         OK ${nodeVersion}\n`
    : `  Node         ERROR ${nodeVersion} (not supported; supported majors: 22, 24, 26)\n`);
  stdout.write(`  Git          ${environment?.git?.ok ? "OK" : "ERROR"}\n`);
  stdout.write(`  GitHub CLI   ${environment?.gh?.ok ? "OK" : "ERROR"}\n`);
  stdout.write(`  GitHub auth  ${environment?.ghAuth?.ok ? "OK" : "ERROR"}\n`);

  stdout.write("\nRuntime protection\n");
  renderLoopProtection(activationMode, stdout, { includeInFlight: true });
  stdout.write(`  Mode         ${activationMode}\n`);
  stdout.write(`  Hooks        ${activation?.hooksConfigured ? "configured" : "not configured"}\n`);
  stdout.write(`  Hook trust   ${activation?.hookTrustVerified ? "verified" : "not verified"}\n`);
  if (activationMode === "stream") {
    stdout.write("  Loop interruption ACTIVE (protected stream)\n");
  } else if (activationMode === "hooks") {
    stdout.write("  Hooks are active; streaming loop interruption is not active.\n");
  } else {
    stdout.write("  LOOP INTERRUPTION NOT ACTIVE\n");
    if (activation?.degradationReason) {
      stdout.write(`  Reason       ${activation.degradationReason}\n`);
    }
  }

  const nativeMemory = result?.nativeCodexMemory;
  if (nativeMemory && nativeMemory.status !== "not_applicable") {
    stdout.write("\nNative Codex memory\n");
    if (nativeMemory.status === "isolated" && nativeMemory.ok === true) {
      stdout.write("  Status       isolated\n");
    } else if (nativeMemory.status === "drift_detected") {
      stdout.write("  Status       DRIFT DETECTED\n");
      if (Array.isArray(nativeMemory.reasons) && nativeMemory.reasons.length > 0) {
        stdout.write(`  Reasons      ${nativeMemory.reasons.join(", ")}\n`);
      }
      stdout.write("  Action       run: node .\\scripts\\isolate-native-codex-memory.mjs\n");
      stdout.write("               review the dry-run, then rerun with --apply and restart Codex\n");
    } else {
      stdout.write(`  Status       ${String(nativeMemory.status || "check_failed")}\n`);
      if (nativeMemory.error) stdout.write(`  Error        ${nativeMemory.error}\n`);
      stdout.write("  Action       verify native Codex memory isolation before relying on Agent Hub as the sole durable memory\n");
    }
  }

  if (authority && Object.keys(authority).length > 0) {
    stdout.write("\nDelivery Authority\n");
    if (authority.supported === false) {
      stdout.write(`  Status       unsupported${authority.requiredByMode ? " (required by protection mode)" : ""}\n`);
    } else if (!authority.installed) {
      stdout.write(`  Status       not installed${authority.requiredByMode ? " (required)" : ""}\n`);
    } else {
      stdout.write(`  Version      ${value(authority.version, authority.legacy ? "legacy" : "unknown")}\n`);
      stdout.write(`  Relation     ${value(authority.relation)}\n`);
    }
  }

  const hookTrustRequired = activation?.degradationReason === "hook_trust_required"
    || (activation?.hooksConfigured === true && activation?.hookTrustVerified !== true);
  if (activationMode === "none" && hookTrustRequired) {
    stdout.write("\nAction required\n");
    stdout.write("  GitHub Delivery has not verified Codex hook trust for this installation.\n");
    stdout.write("  If these exact hooks are already trusted in Codex, they do not need to be trusted again.\n");
    stdout.write("  1. If needed, open /hooks in Codex and review/trust the GitHub Delivery hooks.\n");
    stdout.write("  2. Run: npx github-delivery setup\n");
  }

  if (environment?.ok === false) {
    stdout.write("\nEnvironment action required\n");
    stdout.write("  Fix the ERROR prerequisites above before relying on GitHub Delivery.\n");
  }
}

function updateTargetVersion(result) {
  return result?.sourceVersion
    || result?.release?.version
    || result?.assets?.version
    || result?.authorityHost?.targetVersion
    || "unknown";
}

function renderUpdateProgress(event, stdout) {
  if (!event || typeof event !== "object") return;
  if (event.stage === "checking_release") {
    stdout.write("Checking latest stable release...\n");
  } else if (event.stage === "release_verified") {
    stdout.write(`Verified release v${value(event.version)}.\n`);
  } else if (event.stage === "installing_skill") {
    stdout.write(`Updating skill ${value(event.currentVersion)} -> ${value(event.targetVersion)}...\n`);
  } else if (event.stage === "skill_installed") {
    stdout.write(event.backupPath
      ? `Skill files installed. Backup: ${event.backupPath}\n`
      : "Skill files installed.\n");
  } else if (event.stage === "skill_verified") {
    stdout.write("Skill installation verified.\n");
  } else if (event.stage === "updating_authority") {
    stdout.write(`Updating Windows approval GUI ${value(event.currentVersion, "not installed")} -> ${value(event.targetVersion)}...\n`);
  } else if (event.stage === "authority_updated") {
    stdout.write(`Windows approval GUI is ready at v${value(event.version)}.\n`);
  }
}

function renderUpdateResult(result, stdout) {
  const currentVersion = result?.previousVersion || result?.currentVersion || "unknown";
  const targetVersion = updateTargetVersion(result);
  const authority = result?.authorityHost || {};

  if (result?.apply !== true) {
    stdout.write("\nGitHub Delivery update plan\n");
    stdout.write(`  Skill        ${currentVersion} -> ${targetVersion}\n`);
    if (authority?.targetVersion) {
      stdout.write(`  Authority    ${value(authority.currentVersion, "not installed")} -> ${authority.targetVersion}\n`);
    }
    const formatOnly = Array.isArray(result?.formatOnlyTargetConvergedLocalModifications)
      ? result.formatOnlyTargetConvergedLocalModifications.length
      : 0;
    if (formatOnly > 0) {
      stdout.write(`  Formatting   ${formatOnly} file(s) differ only by BOM/line endings and already match target content\n`);
    }
    if (result?.action === "already_current" && authority?.required !== true) {
      stdout.write("No update is required.\n");
    } else if (result?.action === "already_ahead") {
      stdout.write("The installed skill is newer than the latest stable release; no update will be applied.\n");
    } else if (result?.action === "blocked_local_modifications") {
      const blocking = Array.isArray(result?.blockingLocalModifications)
        ? result.blockingLocalModifications
        : [];
      stdout.write("Update is blocked because the managed installation has local modifications.\n");
      if (blocking.length > 0) {
        stdout.write(`  Blocking     ${blocking.length} file(s)\n`);
        for (const entry of blocking.slice(0, 20)) {
          stdout.write(`    - ${entry.path} (${entry.reason})\n`);
        }
        if (blocking.length > 20) stdout.write(`    ... and ${blocking.length - 20} more\n`);
      }
      stdout.write("If you reviewed these differences and intend to replace them with the verified release:\n");
      stdout.write("  npx github-delivery update --apply --replace-local-modifications\n");
      stdout.write("A rollback backup of the existing installation is created before replacement.\n");
    } else {
      stdout.write("Run: npx github-delivery update --apply\n");
    }
    return;
  }

  if (result?.updated === true) {
    stdout.write("\nGitHub Delivery updated successfully.\n");
    if (currentVersion !== "unknown" || targetVersion !== "unknown") {
      stdout.write(`  Skill        ${currentVersion} -> ${targetVersion}\n`);
    }
    if (authority?.changed === true) {
      stdout.write(`  Authority GUI ${value(authority.currentVersion, "not installed")} -> ${value(authority.targetVersion || authority?.installed?.version)}\n`);
    }
    if (result?.backupPath) stdout.write(`  Backup       ${result.backupPath}\n`);
    return;
  }

  if (result?.action === "already_current") {
    stdout.write(`\nGitHub Delivery is already current at v${targetVersion}.\n`);
    return;
  }
  if (result?.action === "already_ahead") {
    stdout.write("\nThe installed skill is newer than the latest stable release; no update was applied.\n");
    return;
  }
  stdout.write(`\nNo update was applied (${result?.action || "unknown reason"}).\n`);
}

function renderBootstrapResult(result, stdout) {
  if (result.action === "start") {
    const opened = result.started && result.ready !== false && result.shown !== false;
    stdout.write(opened
      ? "GitHub Delivery Control Center is open and Authority is ready.\n"
      : `GitHub Delivery Control Center was not opened (${result.reason || "unknown reason"}).\n`);
    if (result.exePath) stdout.write(`  Location     ${result.exePath}\n`);
    if (opened) {
      stdout.write("Closing the window keeps Delivery Authority running in the notification area.\n");
      stdout.write("To exit completely, right-click the notification-area icon and choose Exit.\n");
    } else if (result.diagnosticsPath) {
      stdout.write(`  Diagnostics: ${result.diagnosticsPath}\n`);
    }
    return;
  }
  if (result.action === "autostart") {
    if (result.reason && result.enabled === undefined) {
      stdout.write(`Windows login auto-start could not be changed (${result.reason}).\n`);
      return;
    }
    const enabled = result.enabled ?? result.configured === true;
    stdout.write(enabled
      ? "Windows login auto-start is enabled.\n"
      : "Windows login auto-start is disabled.\n");
    return;
  }
  if (result.action === "install") {
    stdout.write(result.verified === false
      ? "GitHub Delivery installation did not verify.\n"
      : "GitHub Delivery installed successfully.\n");
    if (result.watchdog !== undefined) {
      renderLoopProtection(watchdogModeFromResult(result.watchdog), stdout);
    }
    if (result.authorityHost?.installed) {
      stdout.write(`  Authority GUI is installed${result.authorityHost.installed.version ? ` (${result.authorityHost.installed.version})` : ""}\n`);
      stdout.write("  Start it later with: npx github-delivery start\n");
    }
    return;
  }
  if (result.action === "setup") {
    stdout.write(result.status === "ready"
      ? "GitHub Delivery setup complete.\n"
      : "GitHub Delivery setup needs one more step.\n");
    if (result.watchdog !== undefined) {
      renderLoopProtection(watchdogModeFromResult(result.watchdog), stdout);
    }
    if (result.status === "ready") stdout.write("  Start the approval GUI with: npx github-delivery start\n");
    if (result.guidance) stdout.write(`  ${result.guidance}\n`);
    return;
  }
  stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

function stableUpdatePlan(result) {
  return result?.kind === "github-delivery/stable-update-plan";
}

function printResult(result, { stdout = process.stdout, options = {} } = {}) {
  if (!result || result.action === "help") return;
  if (result.action === "doctor" && options.json !== true) {
    renderDoctor(result, stdout);
    return;
  }
  if (options.command === "update" || stableUpdatePlan(result)) {
    renderUpdateResult(result, stdout);
    return;
  }
  if (["install", "setup", "start", "autostart"].includes(result.action)) {
    renderBootstrapResult(result, stdout);
    return;
  }
  stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

function closeFailureLabel(reason) {
  if (reason === "no_main_window") return "no main window is available for a graceful close";
  if (reason === "current_process") return "the blocker is the current GitHub Delivery process";
  if (reason === "process_not_found") return "the process was not found when the close was requested";
  if (reason === "close_request_failed") return "the graceful close request failed";
  return value(reason, "graceful close was not requested");
}

export function renderCommandError(error, stderr = process.stderr, argv = process.argv.slice(2)) {
  const message = String(error?.message || error);
  if (message !== "install_target_locked") {
    stderr.write(`${message}\n`);
    return;
  }

  const blockers = Array.isArray(error?.blockers) ? error.blockers : [];
  const closeResults = Array.isArray(error?.closeResults) ? error.closeResults : [];
  const resultByPid = new Map(closeResults.map((result) => [Number(result?.pid), result]));
  stderr.write("GitHub Delivery update is still blocked by process handles in the installed skill.\n");
  for (const blocker of blockers) {
    const pid = Number(blocker?.pid);
    stderr.write(`  - ${value(blocker?.name, "process")} (PID ${value(blocker?.pid)})\n`);
    const closeResult = resultByPid.get(pid);
    if (closeResult?.requested === false) {
      stderr.write(`    Graceful close unavailable: ${closeFailureLabel(closeResult.reason)}.\n`);
    }
    if (Number.isSafeInteger(pid) && pid > 0) {
      stderr.write("    Inspect before stopping it:\n");
      stderr.write(`      Get-CimInstance Win32_Process -Filter \"ProcessId = ${pid}\" | Select-Object ProcessId,ParentProcessId,ExecutablePath,CommandLine\n`);
    }
  }
  if (error?.probeError) stderr.write(`  Lock probe: ${error.probeError}\n`);
  stderr.write("Close or stop the owning application/process yourself, then rerun the update.\n");
  const replace = argv.includes("--replace-local-modifications") ? " --replace-local-modifications" : "";
  stderr.write(`  npx github-delivery update --apply${replace}\n`);
  stderr.write("GitHub Delivery does not force-kill blocking processes automatically.\n");
}

async function runTraceAnalyze(argv, stdout) {
  if (argv.includes("--help") || argv.includes("-h")) {
    stdout.write(HELP_TEXT);
    return { action: "help" };
  }
  const json = argv.includes("--json");
  const positional = argv.slice(1).filter((arg) => arg !== "--json");
  if (positional.length !== 1 || positional[0].startsWith("--")) {
    throw new Error("trace-analyze requires exactly one JSONL trace path");
  }
  const path = positional[0];
  const input = path === "-" ? process.stdin : createReadStream(path, { highWaterMark: 256 * 1024 });
  const analysis = await analyzeTraceStream(input);
  stdout.write(json
    ? `${JSON.stringify(analysis, null, 2)}\n`
    : renderTraceAnalysis(analysis));
  return { action: "trace-analyze", path, analysis };
}

export async function main(argv = process.argv.slice(2), dependencies = {}) {
  const stdout = dependencies.stdout || process.stdout;
  if (argv[0] === "trace-analyze") return runTraceAnalyze(argv, stdout);

  const parse = dependencies.parseBootstrapArgs || parseBootstrapArgs;
  const options = parse(argv);
  if (options.help) {
    stdout.write(HELP_TEXT);
    return { action: "help" };
  }
  const runtimeDependencies = { ...dependencies };
  if (options.command === "update" && options.apply) {
    const upstreamProgress = dependencies.onProgress;
    runtimeDependencies.onProgress = (event) => {
      if (typeof upstreamProgress === "function") upstreamProgress(event);
      renderUpdateProgress(event, stdout);
    };
  }
  const run = runtimeDependencies.runBootstrap || (await import("./lib/bootstrap-command.mjs")).runBootstrap;
  const result = await run(argv, runtimeDependencies);
  printResult(result, { stdout, options });
  return result;
}

if (isDirectExecution(import.meta.url)) {
  main().catch((error) => {
    renderCommandError(error, process.stderr, process.argv.slice(2));
    process.exitCode = 1;
  });
}
