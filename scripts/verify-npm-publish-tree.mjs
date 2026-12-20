#!/usr/bin/env node
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

const platforms = ["linux", "win32"];
const readJson = path => JSON.parse(readFileSync(path, "utf8"));
const stat = path => lstatSync(path, { throwIfNoEntry: false });
const packageName = platform => "@pnpm/exe." + platform + "-x64";

function lockedVersion(root) {
  const pkg = readJson(join(root, "package.json"));
  const lock = readJson(join(root, "package-lock.json"));
  const version = pkg.optionalDependencies?.[packageName("linux")];
  const pins = Object.fromEntries(platforms.map(os => [packageName(os), version]));
  if (!/^\d+\.\d+\.\d+$/.test(version) ||
      !isDeepStrictEqual(pkg, { private: true, optionalDependencies: pins }) ||
      lock.lockfileVersion !== 3 || Object.keys(lock.packages ?? {}).length !== platforms.length + 1 ||
      !isDeepStrictEqual(lock.packages[""], { optionalDependencies: pins })) {
    throw new Error("publishing_lock_invalid");
  }
  for (const os of platforms) {
    const name = packageName(os);
    const entry = lock.packages["node_modules/" + name];
    const tarball = name.split("/")[1] + "-" + version + ".tgz";
    if (entry?.version !== version || entry.optional !== true ||
        entry.resolved !== "https://registry.npmjs.org/" + name + "/-/" + tarball ||
        !/^sha512-[A-Za-z0-9+/]{86}==$/.test(entry.integrity) ||
        !isDeepStrictEqual(entry.os, [os]) || !isDeepStrictEqual(entry.cpu, ["x64"]) ||
        entry.dependencies || entry.bundleDependencies || entry.hasInstallScript) {
      throw new Error("publishing_lock_invalid:" + name);
    }
  }
  return version;
}

export function verifyPublishingTree(root, { platform = process.platform, arch = process.arch } = {}) {
  if (!platforms.includes(platform) || arch !== "x64") throw new Error("publishing_platform_unsupported");
  const version = lockedVersion(root);
  const name = packageName(platform);
  const modules = join(root, "node_modules");
  const scope = join(modules, "@pnpm");
  const dir = join(modules, name);
  // Optional dependencies select the host binary. Absence on the host is fatal.
  if (![modules, scope, dir].every(path => stat(path)?.isDirectory()) ||
      !stat(join(dir, "package.json"))?.isFile()) {
    throw new Error("publishing_dependency_missing:" + name);
  }
  if (readdirSync(modules).some(item => !["@pnpm", ".package-lock.json"].includes(item)) ||
      readdirSync(scope).length !== 1 || stat(join(dir, "node_modules"))) {
    throw new Error("publishing_dependency_unlocked");
  }
  const installed = readJson(join(dir, "package.json"));
  if (installed.name !== name || installed.version !== version) {
    throw new Error("publishing_dependency_version_mismatch:" + name);
  }
  const executable = join(dir, platform === "win32" ? "pnpm.exe" : "pnpm");
  if (!stat(executable)?.isFile()) throw new Error("publishing_executable_missing");
  return { name, version, executable };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    console.log(JSON.stringify(verifyPublishingTree(resolve(".github/npm-publish")), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
