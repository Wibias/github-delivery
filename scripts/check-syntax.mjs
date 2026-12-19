#!/usr/bin/env node
import { readdirSync, readFileSync } from "node:fs";
import { resolve, relative, join, sep } from "node:path";
import vm from "node:vm";
import { isDirectExecution } from "./lib/direct-execution.mjs";
import { boundedSpawnSync } from "./lib/subprocess-policy.mjs";

function toPosix(path) {
  return path.split(sep).join("/");
}

function collectMjs(root, start, output) {
  const absolute = join(root, start);
  for (const entry of readdirSync(absolute, { withFileTypes: true })) {
    const path = join(absolute, entry.name);
    if (entry.isDirectory()) collectMjs(root, toPosix(relative(root, path)), output);
    else if (entry.isFile() && entry.name.endsWith(".mjs")) output.push(toPosix(relative(root, path)));
  }
}

export function syntaxCheckTargets(root = process.cwd()) {
  root = resolve(root);
  const targets = [];
  collectMjs(root, "scripts", targets);
  collectMjs(root, "tests/unit", targets);
  return [...new Set(targets)].sort();
}

export function checkSyntax({ root = process.cwd(), spawn = boundedSpawnSync } = {}) {
  root = resolve(root);
  const failures = [];
  for (const path of syntaxCheckTargets(root)) {
    const file = join(root, ...path.split("/"));
    if (typeof vm.SourceTextModule === "function") {
      try {
        // Parse each .mjs independently. Never link imports or evaluate the module.
        new vm.SourceTextModule(readFileSync(file, "utf8"), { identifier: file });
        continue;
      } catch {
        // Let node --check report the original file, line and caret.
      }
    }
    const result = spawn(process.execPath, ["--check", file], {
      encoding: "utf8",
      windowsHide: true,
    });
    if (result.status !== 0) {
      failures.push({ path, stderr: String(result.stderr || result.stdout || "").trim() });
    }
  }
  if (failures.length > 0) {
    for (const failure of failures) {
      process.stderr.write(`${failure.path}\n${failure.stderr}\n`);
    }
    return false;
  }
  return true;
}

if (isDirectExecution(import.meta.url)) {
  // Use one bounded process for the full list on Node versions that gate the parser.
  const flag = "--experimental-vm-modules";
  if (!vm.SourceTextModule && process.allowedNodeEnvironmentFlags.has(flag) && !process.execArgv.includes(flag)) {
    const result = boundedSpawnSync(process.execPath, [flag, process.argv[1]], {
      stdio: "inherit",
      windowsHide: true,
    });
    if (result.error) process.stderr.write(`${result.stderr || result.error.message}\n`);
    process.exitCode = result.status ?? 1;
  } else if (!checkSyntax()) {
    process.exitCode = 1;
  }
}
