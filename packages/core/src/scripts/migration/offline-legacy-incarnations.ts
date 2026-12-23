/** Private, process-local evidence; never persisted as historical capture proof. */
import { closeSync, constants, fstatSync, lstatSync, openSync, type BigIntStats } from "node:fs";
import { dirname } from "node:path";
export type OwnedKind = "file" | "directory";
function refuse(): never { throw new Error("Owned DATA incarnation changed; pending fence required"); }
function identity(s: BigIntStats) { return [s.dev, s.ino, s.birthtimeNs, s.mode, s.uid, s.gid].join(":"); }
function stamp(s: BigIntStats) { return [identity(s), s.nlink, s.size, s.ctimeNs, s.mtimeNs].join(":"); }
function read(path: string, kind: OwnedKind) {
  const before = lstatSync(path, { bigint: true });
  if (!process.getuid || before.uid !== BigInt(process.getuid()) || before.mode & 0o077n || before.isSymbolicLink() ||
      (kind === "directory" ? !before.isDirectory() : !before.isFile() || before.nlink !== 1n)) refuse();
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | (kind === "directory" ? constants.O_DIRECTORY : 0));
  try { if (stamp(fstatSync(fd, { bigint: true })) !== stamp(before) || stamp(lstatSync(path, { bigint: true })) !== stamp(before)) refuse(); }
  finally { closeSync(fd); }
  return before;
}
export class Incarnations {
  private readonly admitted = new Map<string, { kind: OwnedKind; stamp: string }>();
  private readonly constructing = new Map<string, string>();
  admit(path: string, kind: OwnedKind): void {
    const current = stamp(read(path, kind)), prior = this.admitted.get(path);
    if (prior && (prior.kind !== kind || prior.stamp !== current)) refuse();
    if (!prior) this.admitted.set(path, { kind, stamp: current });
  }
  admitDescriptor(path: string, kind: OwnedKind, descriptor: BigIntStats): void {
    if (stamp(read(path, kind)) !== stamp(descriptor)) refuse();
    this.admit(path, kind);
  }
  /** Every admitted directory has a full stamp, including while being constructed. */
  beginDirectory(path: string): void {
    if (this.admitted.has(path) || this.constructing.has(path)) refuse();
    this.admit(path, "directory");
    this.constructing.set(path, identity(read(path, "directory")));
  }
  finishDirectory(path: string): void {
    if (identity(read(path, "directory")) !== this.constructing.get(path)) refuse();
    this.admit(path, "directory"); this.constructing.delete(path);
  }
  /** Explicit, single-entry creation ticket, NOT a verification-time rebaseline.
   * A parent must match its prior full stamp before the own mkdir/open(O_EXCL).
   * Only constructing parents may receive the resulting expected metadata update.
   * Path syscalls still cannot isolate a malicious same-UID syscall racer. */
  async createEntry<T>(path: string, create: () => Promise<T>, dispose?: (result: T) => Promise<void>): Promise<T> {
    const parent = dirname(path), prior = this.admitted.get(parent);
    if (!prior) return create();
    if (!this.constructing.has(parent) || prior.kind !== "directory") refuse();
    this.admit(parent, "directory");
    const before = read(parent, "directory"), result = await create();
    try {
      const after = read(parent, "directory");
      if (identity(before) !== identity(after)) refuse();
      this.admitted.set(parent, { kind: "directory", stamp: stamp(after) });
      return result;
    } catch (error) { await dispose?.(result); throw error; }
  }
  assertCurrent(): void {
    if (this.constructing.size) refuse();
    for (const [path, expected] of this.admitted) this.admit(path, expected.kind);
  }
  /** Existing ancestor chains: retain identity only for mutable outer destination parents.
   * Owned DATA roots/subdirectories themselves receive full stamps above. */
  private readonly parents = new Map<string, string>();
  parentChain(path: string): void {
    for (let p = dirname(path);; p = dirname(p)) {
      const s = lstatSync(p, { bigint: true });
      if (!s.isDirectory() || s.isSymbolicLink()) refuse();
      const current = identity(s), prior = this.parents.get(p);
      if (prior !== undefined && prior !== current) refuse();
      if (prior === undefined) this.parents.set(p, current);
      if (dirname(p) === p) break;
    }
  }
  assertParents(): void {
    for (const [path, expected] of this.parents) {
      const s = lstatSync(path, { bigint: true });
      if (!s.isDirectory() || s.isSymbolicLink() || identity(s) !== expected) refuse();
    }
  }
}
