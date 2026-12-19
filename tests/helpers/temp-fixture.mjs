import { lstatSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after } from "node:test";

// Junctions exercise directory-link handling on Windows without requiring Developer Mode.
export function linkFixtureDirectory(t, target, link) {
  try {
    symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
    return true;
  } catch (error) {
    if (process.platform !== "win32" || !["EPERM", "EACCES"].includes(error.code)) throw error;
    t.skip(`Creating a Windows junction was denied (${error.code})`);
    return false;
  }
}

// Bind ownership at creation, including in helpers and at file scope. Never
// discover cleanup targets by scanning the shared temporary directory.
export function tempFixture(prefix) {
  if (!/^[a-z0-9-]+-$/.test(prefix)) throw new Error("invalid fixture prefix");
  const parent = realpathSync(tmpdir());
  const path = mkdtempSync(join(parent, prefix));
  const owner = lstatSync(path, { bigint: true });
  after(() => {
    const current = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    if (!current) return;
    if (!current.isDirectory() || current.dev !== owner.dev || current.ino !== owner.ino
        || dirname(realpathSync(path)) !== parent) {
      throw new Error("refusing to remove replaced fixture: " + path);
    }
    rmSync(path, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
  });
  return path;
}
