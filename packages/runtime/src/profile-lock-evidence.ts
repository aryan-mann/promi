/** Private acquisition evidence. No process probing; no exported lease implementation. */
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, type BigIntStats } from "node:fs";
import { join } from "node:path";
const denied = (): never => { throw new Error("Profile lock acquisition evidence changed"); };
function stamp(s: BigIntStats): string {
  return [s.dev, s.ino, s.mode, s.uid, s.gid, s.nlink, s.size, s.birthtimeNs, s.ctimeNs, s.mtimeNs].join(":");
}
function privateNode(s: BigIntStats, directory: boolean): void {
  if (!process.getuid || s.uid !== BigInt(process.getuid()) || (s.mode & 0o077n) !== 0n ||
      s.isSymbolicLink() || (directory ? !s.isDirectory() : !s.isFile() || s.nlink !== 1n || s.size > 4096n)) denied();
}
export function readLockEvidence(path: string) {
  const directory = lstatSync(path, { bigint: true }); privateNode(directory, true);
  const d = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    if (stamp(fstatSync(d, { bigint: true })) !== stamp(directory)) denied();
    const name = join(path, "owner.json"), before = lstatSync(name, { bigint: true }); privateNode(before, false);
    const f = openSync(name, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (stamp(fstatSync(f, { bigint: true })) !== stamp(before)) denied();
      const buffer = Buffer.alloc(4097); let length = 0;
      while (length < buffer.length) { const n = readSync(f, buffer, length, buffer.length - length, null); if (!n) break; length += n; }
      if (length > 4096 || BigInt(length) !== before.size || stamp(fstatSync(f, { bigint: true })) !== stamp(before) ||
          stamp(lstatSync(name, { bigint: true })) !== stamp(before) ||
          stamp(fstatSync(d, { bigint: true })) !== stamp(directory) || stamp(lstatSync(path, { bigint: true })) !== stamp(directory)) denied();
      return { directory: stamp(directory), owner: stamp(before), data: buffer.subarray(0, length).toString("utf8") };
    } finally { closeSync(f); }
  } finally { closeSync(d); }
}
