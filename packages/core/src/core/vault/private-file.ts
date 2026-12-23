import { constants, lstatSync, renameSync, openSync, closeSync, fsyncSync, type Stats } from "node:fs";
import { lstat, open, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, normalize, parse, relative, sep } from "node:path";
import { randomUUID } from "node:crypto";

import { VaultError, safeError } from "./errors.js";

export const MAX_VAULT_FILE_BYTES = 16 * 1024 * 1024;

function missing(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function directories(path: string): string[] {
  if (typeof constants.O_NOFOLLOW !== "number" || typeof constants.O_DIRECTORY !== "number") {
    throw new VaultError("UNSAFE_PATH");
  }
  if (!isAbsolute(path) || normalize(path) !== path) throw new VaultError("UNSAFE_PATH");
  const root = parse(path).root;
  const result = [root];
  let current = root;
  for (const part of relative(root, dirname(path)).split(sep).filter(Boolean)) {
    current = join(current, part);
    result.push(current);
  }
  return result;
}

function validLeaf(stat: { isFile(): boolean; isSymbolicLink(): boolean; mode: number; nlink: number; uid: number }): void {
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0
    || (process.getuid && stat.uid !== process.getuid())) throw new VaultError("UNSAFE_PATH");
}

/** Callers provide an already-created private directory; we never chmod an unrelated path. */
async function checkPath(path: string): Promise<void> {
  const dirs = directories(path);
  for (const dir of dirs) {
    const stat = await lstat(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new VaultError("UNSAFE_PATH");
    if (dir === dirname(path) && ((stat.mode & 0o077) !== 0
      || (process.getuid && stat.uid !== process.getuid()))) throw new VaultError("UNSAFE_PATH");
  }
}

function checkPathSync(path: string): void {
  for (const dir of directories(path)) {
    const stat = lstatSync(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new VaultError("UNSAFE_PATH");
    if (dir === dirname(path) && ((stat.mode & 0o077) !== 0
      || (process.getuid && stat.uid !== process.getuid()))) throw new VaultError("UNSAFE_PATH");
  }
  try { validLeaf(lstatSync(path)); } catch (error) { if (!missing(error)) throw error; }
}

export async function readPrivateFile(path: string): Promise<string | undefined> {
  try {
    await checkPath(path);
    let before: Stats;
    try { before = await lstat(path); } catch (error) { if (missing(error)) return undefined; throw error; }
    validLeaf(before);
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      validLeaf(stat);
      if (stat.ino !== before.ino || stat.dev !== before.dev) throw new VaultError("UNSAFE_PATH");
      if (stat.size > MAX_VAULT_FILE_BYTES) throw new VaultError("LIMIT_EXCEEDED");
      const bytes = Buffer.alloc(stat.size + 1);
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
        if (bytesRead === 0) break;
        offset += bytesRead;
      }
      if (offset !== stat.size) throw new VaultError("CORRUPT");
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, offset));
    } finally { await file.close(); }
  } catch (error) { throw safeError(error, "IO"); }
}

/**
 * Core's profile-wide single-writer lock is required across processes. The store also serializes
 * in-process writers and compares the entire previous ciphertext, not merely the revision number.
 * No await occurs between the last epoch guard, rename, and publication of the committed snapshot.
 */
export async function writePrivateFile(
  path: string, text: string, previous: string | undefined,
  guard: () => void, committed: () => void,
): Promise<void> {
  if (Buffer.byteLength(text) > MAX_VAULT_FILE_BYTES) throw new VaultError("LIMIT_EXCEEDED");
  const temp = join(dirname(path), `.vault-${randomUUID()}.tmp`);
  let created = false;
  try {
    await checkPath(path);
    guard();
    const file = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    created = true;
    try {
      guard();
      await file.chmod(0o600);
      guard();
      await file.writeFile(text, "utf8");
      guard();
      await file.sync();
      guard();
    } finally { await file.close(); }
    const current = await readPrivateFile(path);
    guard();
    if (current !== previous) throw new VaultError("STALE_REVISION");
    checkPathSync(path);
    const directory = openSync(dirname(path), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try {
      guard();
      renameSync(temp, path);
      created = false;
      committed();
      // Only the tiny final commit is synchronous; encryption/KDF and bulk I/O are not.
      fsyncSync(directory);
    } finally { closeSync(directory); }
  } catch (error) { throw safeError(error, "IO"); }
  finally { if (created) { try { await unlink(temp); } catch { /* No sensitive diagnostic. */ } } }
}
