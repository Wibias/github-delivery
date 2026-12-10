import { randomUUID } from "node:crypto";
import { closeSync, linkSync, openSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const unsupportedLink = new Set(["ENOSYS", "ENOTSUP", "EOPNOTSUPP", "EPERM", "EXDEV", "EINVAL"]);

function removeOwned(path) {
  try {
    unlinkSync(path);
  } catch (error) {
    if (error.code !== "ENOENT") process.emitWarning("Could not remove incomplete JSON " + path + ": " + error.code);
  }
}

function writeExclusive(path, bytes, mode, write) {
  const descriptor = openSync(path, "wx", mode);
  try {
    try {
      write(descriptor, bytes, "utf8");
    } finally {
      closeSync(descriptor);
    }
  } catch (error) {
    removeOwned(path);
    throw error;
  }
}

export function writeNewJson(path, value, { mode = 0o666, write = writeFileSync, link = linkSync } = {}) {
  const target = resolve(path);
  const bytes = JSON.stringify(value, null, 2) + "\n";
  const temporary = target + "." + randomUUID() + ".tmp";
  writeExclusive(temporary, bytes, mode, write);
  try {
    try {
      link(temporary, target);
    } catch (error) {
      if (!unsupportedLink.has(error.code)) throw error;
      writeExclusive(target, bytes, mode, write);
    }
  } finally {
    removeOwned(temporary);
  }
}
