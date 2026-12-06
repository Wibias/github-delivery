#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const tracked = new Set(["npm", "tar", "glob", "minimatch"]);
const readJson = path => JSON.parse(readFileSync(path, "utf8"));

export function verifyPublishingTree(root) {
  const lock = readJson(join(root, "package-lock.json"));
  const expected = new Map(Object.entries(lock.packages ?? {})
    .filter(([path]) => /(?:^|\/)node_modules\/(?:npm|tar|glob|minimatch)$/.test(path))
    .map(([path, entry]) => [path, entry.version]));
  if (!expected.has("node_modules/npm") ||
      expected.get("node_modules/npm") !== lock.packages[""]?.devDependencies?.npm) {
    throw new Error("publishing_npm_lock_missing_or_unpinned");
  }
  for (const name of ["tar", "glob", "minimatch"]) {
    if (![...expected.keys()].some(path => path.endsWith("/" + name))) {
      throw new Error("publishing_dependency_lock_missing:" + name);
    }
  }
  const actual = new Map();
  function visit(parent = "") {
    const relative = parent ? parent + "/node_modules" : "node_modules";
    const directory = join(root, relative);
    if (!existsSync(directory)) return;
    function inspect(name) {
      const path = relative + "/" + name;
      const manifest = join(root, path, "package.json");
      if (!existsSync(manifest)) return;
      const entry = readJson(manifest);
      if (tracked.has(name) || tracked.has(entry.name)) actual.set(path, entry.version);
      visit(path);
    }
    for (const item of readdirSync(directory, { withFileTypes: true })) {
      if (!item.isDirectory() || item.name.startsWith(".")) continue;
      if (item.name.startsWith("@")) {
        for (const sub of readdirSync(join(directory, item.name), { withFileTypes: true })) {
          if (sub.isDirectory()) inspect(item.name + "/" + sub.name);
        }
      } else inspect(item.name);
    }
  }
  visit();
  for (const [path, version] of expected) {
    if (!version || actual.get(path) !== version) {
      throw new Error("publishing_dependency_version_mismatch:" + path);
    }
  }
  for (const path of actual.keys()) {
    if (!expected.has(path)) throw new Error("publishing_dependency_unlocked:" + path);
  }
  return Object.fromEntries([...actual].sort(([a], [b]) => a.localeCompare(b)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    console.log(JSON.stringify(verifyPublishingTree(resolve(".github/npm-publish")), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
