import { createHash } from "node:crypto";
import type { Incarnations } from "./offline-legacy-incarnations.js";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export async function syncPrivateDirectories(root: string): Promise<void> {
  for (const entry of await readdir(root, { withFileTypes: true })) if (entry.isDirectory()) await syncPrivateDirectories(join(root, entry.name));
  const directory = await open(root, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await directory.sync(); } finally { await directory.close(); }
}

export const inside = (root: string, path: string) => path === root || path.startsWith(root + sep);
export async function canonicalDirectory(path: string): Promise<string> {
  if (!isAbsolute(path) || resolve(path) !== path || !process.getuid) throw new Error("Noncanonical migration root");
  for (let current = path;; current = dirname(current)) {
    const stat = await lstat(current);
    if (!stat.isDirectory() || stat.isSymbolicLink() || await realpath(current) !== current) throw new Error("Unsafe migration directory chain");
    if (current === path && stat.uid !== process.getuid()) throw new Error("Foreign migration source owner");
    if (dirname(current) === current) break;
  }
  return path;
}
export type CopyReceipt = { path: string; bytes: number; sha256: string };
/** Descriptor-stable, bounded-memory copy. No source chmod, repair, link traversal or logs. */
export async function copyPrivateFile(source: string, destination: string, maxBytes: number, evidence?: Incarnations): Promise<CopyReceipt> {
  await canonicalDirectory(dirname(source));
  const before = await lstat(source);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.uid !== process.getuid!() || before.size > maxBytes) throw new Error("Unsafe or oversized source file");
  const reader = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await reader.stat();
    if (stat.dev !== before.dev || stat.ino !== before.ino) throw new Error("Source file identity changed");
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
    const create = () => open(destination, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, before.mode & 0o100 ? 0o700 : 0o600);
    const writer = evidence ? await evidence.createEntry(destination, create, writer => writer.close()) : await create();
    try {
      const hash = createHash("sha256"), chunk = Buffer.alloc(64 * 1024);
      let bytes = 0;
      for (;;) {
        const read = await reader.read(chunk);
        if (!read.bytesRead) break;
        bytes += read.bytesRead;
        if (bytes > maxBytes || bytes > before.size) throw new Error("Source grew during copy");
        const value = chunk.subarray(0, read.bytesRead); hash.update(value);
        let written = 0;
        while (written < value.length) {
          const result = await writer.write(value.subarray(written));
          if (!result.bytesWritten) throw new Error("Private copy write failed");
          written += result.bytesWritten;
        }
      }
      const after = await reader.stat(), pathAfter = await lstat(source);
      if (bytes !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs || pathAfter.dev !== before.dev || pathAfter.ino !== before.ino) throw new Error("Source changed during copy");
      await writer.sync();
      if (evidence) evidence.admitDescriptor(destination, "file", await writer.stat({ bigint: true }));
      return { path: destination, bytes, sha256: hash.digest("hex") };
    } finally { await writer.close(); }
  } finally { await reader.close(); }
}
export async function copyPrivateTree(source: string, destination: string, limits: { files: number; bytes: number; fileBytes: number }, evidence?: Incarnations): Promise<CopyReceipt[]> {
  await canonicalDirectory(source);
  // Never recursively copy migration artifacts into themselves, even on operator error.
  if (inside(source, destination) || inside(destination, source)) throw new Error("Overlapping migration copy roots");
  const receipts: CopyReceipt[] = [];
  let total = 0;
  async function walk(directory: string) {
    const entries = await readdir(directory, { withFileTypes: true });
    const ownedDirectory = join(destination, relative(source, directory));
    const create = async () => {
      if (evidence) await mkdir(ownedDirectory, { mode: 0o700 });
      else await mkdir(ownedDirectory, { recursive: true, mode: 0o700 });
    };
    if (evidence) await evidence.createEntry(ownedDirectory, create); else await create();
    evidence?.beginDirectory(ownedDirectory);
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(directory, entry.name);
      if (entry.isSymbolicLink() || (!entry.isDirectory() && !entry.isFile())) throw new Error("Unsupported source links or special files: count>=1");
      if (entry.isDirectory()) { await canonicalDirectory(path); await walk(path); }
      else {
        if (receipts.length >= limits.files) throw new Error("Migration file count limit exceeded");
        const receipt = await copyPrivateFile(path, join(destination, relative(source, path)), Math.min(limits.fileBytes, limits.bytes - total), evidence);
        total += receipt.bytes; receipts.push(receipt);
      }
    }
    evidence?.finishDirectory(ownedDirectory);
  }
  await walk(source); return receipts;
}
