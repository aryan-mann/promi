import { constants, closeSync, fstatSync, fsyncSync, lstatSync, openSync, readSync, renameSync, unlinkSync, writeSync, type Stats } from "node:fs";
import { randomUUID } from "node:crypto";
import { basename, dirname } from "node:path";

import type { UnreadableSettingsFile } from "@promi/protocol";

export type SettingsFileRead =
  | { readonly kind: "missing" }
  | { readonly kind: "parsed"; readonly value: unknown }
  | { readonly kind: "unreadable"; readonly message: string };

/** Read one user-editable JSON settings file without ever treating a broken file as absent. */
export function readSettingsJson(path: string): SettingsFileRead {
  const unreadable: SettingsFileRead = { kind: "unreadable", message: "Settings file is unsafe, unreadable, too large, or invalid JSON." };
  let fd: number | undefined;
  try {
    // Public editable config may be 0644, but must not be writable by other accounts.
    // This policy is NOT suitable for model credentials, vault files, or SQLite databases.
    const valid = (stat: Stats) => {
      if (!process.getuid || !stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid()
        || (stat.mode & 0o7022) !== 0) throw new Error("Unsafe settings file");
    };
    let before: Stats;
    try { before = lstatSync(path); } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return { kind: "missing" };
      throw error;
    }
    valid(before); // A dangling symlink is present and unsafe, never missing.
    if (typeof constants.O_NOFOLLOW !== "number") return unreadable;
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd); valid(stat);
    if (stat.dev !== before.dev || stat.ino !== before.ino || stat.size > 4 * 1024 * 1024) return unreadable;
    const bytes = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, length);
      if (!count) break;
      length += count;
    }
    const after = fstatSync(fd); valid(after);
    const leaf = lstatSync(path); valid(leaf);
    const same = (a: typeof stat, b: typeof stat) => a.dev === b.dev && a.ino === b.ino
      && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
    if (length !== stat.size || !same(stat, after) || !same(after, leaf)) return unreadable;
    const contents = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length));
    try { return { kind: "parsed", value: JSON.parse(contents) }; }
    catch (error) {
      // Preserve actionable syntax coordinates, never the parser's quoted input.
      // Anchor the trusted parser suffix; arbitrary snippets are not diagnostics.
      const location = error instanceof SyntaxError ? / \(line (\d+) column (\d+)\)$/u.exec(error.message) : null;
      const line = Number(location?.[1]), column = Number(location?.[2]);
      if (Number.isSafeInteger(line) && line > 0 && line <= 4 * 1024 * 1024
        && Number.isSafeInteger(column) && column > 0 && column <= 4 * 1024 * 1024) {
        return { kind: "unreadable", message: `Settings file is invalid JSON (line ${line} column ${column}).` };
      }
      return unreadable;
    }
  } catch { return unreadable; }
  finally { if (fd !== undefined) closeSync(fd); }
}

export function unreadableSettingsFile(
  file: UnreadableSettingsFile["file"],
  path: string,
  message: string,
): UnreadableSettingsFile {
  return { file, path, message: message.slice(0, 1_000) };
}

/** Refuse a save that would replace a file the user can still repair. */
export class UnreadableSettingsFileError extends Error {
  constructor(readonly unreadable: UnreadableSettingsFile) {
    super(
      `${basename(unreadable.path)} could not be read (${unreadable.message}). ` +
        "Fix the file and try again, or reset it to defaults in Promi.",
    );
    this.name = "UnreadableSettingsFileError";
  }
}

/** Replace a settings file so a crash leaves either the old or the new complete contents. */
export function writeSettingsFileDurably(path: string, contents: string): void {
  if (readSettingsJson(path).kind === "unreadable") throw new Error("Refusing to overwrite unreadable settings");
  const temporary = `${path}.${randomUUID()}.tmp`;
  let renamed = false;
  try {
    const file = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try {
      const bytes = Buffer.from(contents);
      let offset = 0;
      while (offset < bytes.length) offset += writeSync(file, bytes, offset, bytes.length - offset);
      fsyncSync(file);
    } finally { closeSync(file); }
    if (readSettingsJson(path).kind === "unreadable") throw new Error("Refusing to overwrite unreadable settings");
    renameSync(temporary, path);
    renamed = true;
  } finally { if (!renamed) { try { unlinkSync(temporary); } catch { /* No private diagnostics. */ } } }
  const directory = openSync(dirname(path), "r");
  try {
    fsyncSync(directory);
  } finally {
    closeSync(directory);
  }
}

/** Keep the broken file beside the profile so the user can recover anything in it. */
export function setAsideSettingsFile(path: string, now = new Date()): string {
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  const destination = `${path}.corrupt-${stamp}`;
  renameSync(path, destination);
  return destination;
}
