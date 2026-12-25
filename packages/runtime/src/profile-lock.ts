import { randomUUID } from "node:crypto";
import { readLockEvidence } from "./profile-lock-evidence.js";
import {
  closeSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

interface ProfileLockOwner {
  readonly version: 1;
  readonly pid: number;
  readonly token: string;
  readonly acquiredAt: string;
}

export interface ProfileLock {
  readonly path: string;
  assertCurrent(): void;
  release(): void;
}

const acquiredLocks = new WeakMap<object, { readonly path: string; readonly assertHeld: () => void }>();
/** Authority is factory-private acquisition state/evidence, never a public callback. */
export function assertAcquiredProfileLock(lock: ProfileLock): void {
  const acquired = acquiredLocks.get(lock);
  if (!acquired) throw new Error("Actual acquired ProfileLock required");
  const named = Object.getOwnPropertyDescriptor(lock, "path");
  if (!named || !("value" in named) || named.value !== acquired.path) {
    // Invoke the private guard too, so path tampering latches acquisition loss.
    acquired.assertHeld();
    throw new Error("Profile lock path changed");
  }
  acquired.assertHeld();
}

interface AcquireProfileLockOptions {
  readonly pid?: number;
  readonly isProcessAlive?: (pid: number) => boolean;
  readonly token?: string;
  readonly now?: () => Date;
}

/**
 * Claim exclusive ownership of one profile before any of its databases are opened.
 *
 * The directory creation is the atomic claim. A dead owner's directory may be moved aside and
 * removed, while a live or not-yet-initialized owner fails closed. This protects profile data even
 * when two launchers have different repository/runtime-manifest identities.
 */
export function acquireProfileLock(
  lockDirectory: string,
  options: AcquireProfileLockOptions = {},
): ProfileLock {
  lockDirectory = resolve(lockDirectory);
  const pid = options.pid ?? process.pid;
  const token = options.token ?? randomUUID();
  const now = options.now ?? (() => new Date());
  const isProcessAlive = options.isProcessAlive ?? processIsAlive;
  const owner: ProfileLockOwner = {
    version: 1,
    pid,
    token,
    acquiredAt: now().toISOString(),
  };

  for (;;) {
    try {
      mkdirSync(lockDirectory, { mode: 0o700 });
      try {
        writeFileSync(ownerFile(lockDirectory), `${JSON.stringify(owner)}\n`, {
          encoding: "utf8",
          flag: "wx",
          mode: 0o600,
        });
      } catch (error) {
        rmSync(lockDirectory, { recursive: true, force: true });
        throw error;
      }
      break;
    } catch (error) {
      if (!isAlreadyExists(error)) throw error;
      const existing = readOwner(lockDirectory);
      if (!existing) {
        throw new Error(
          `Promi profile lock ${lockDirectory} has no valid owner; refusing to open the profile. ` +
            "It is safe to delete that directory when Promi is stopped.",
        );
      }
      if (isProcessAlive(existing.pid)) {
        const pid = String(existing.pid);
        throw new Error(
          `Promi profile is already open by process ${pid} (${lockDirectory}). ` +
            `Stop that Promi first, for example with \`kill ${pid}\`, then try again.`,
        );
      }
      const staleDirectory = join(
        dirname(lockDirectory),
        `.${basename(lockDirectory)}.stale-${existing.token}-${randomUUID()}`,
      );
      try {
        renameSync(lockDirectory, staleDirectory);
      } catch (renameError) {
        if (isNotFound(renameError)) continue;
        throw renameError;
      }
      rmSync(staleDirectory, { recursive: true, force: true });
    }
  }

  const admitted = readLockEvidence(lockDirectory);
  if (admitted.data !== `${JSON.stringify(owner)}\n`) throw new Error("Profile lock initialization changed");
  let state: "held" | "lost" | "released" = "held";
  function assertHeld(): void {
    if (state !== "held") throw new Error("Profile lock is no longer held");
    try {
      const named = Object.getOwnPropertyDescriptor(lock, "path");
      if (!named || !("value" in named) || named.value !== lockDirectory) throw new Error("Profile lock path changed");
      const current = readLockEvidence(lockDirectory);
      if (current.directory !== admitted.directory || current.owner !== admitted.owner || current.data !== admitted.data) {
        throw new Error("Profile lock acquisition changed");
      }
    } catch (error) { state = "lost"; throw error; }
  }
  const lock: ProfileLock = {
    path: lockDirectory,
    assertCurrent: assertHeld,
    release(): void {
      if (state === "released") return;
      assertHeld();
      // No recursive removal and no token-only permission to delete a replacement.
      // These synchronous path operations do not isolate a malicious same-UID racer.
      try {
        unlinkSync(ownerFile(lockDirectory));
        rmdirSync(lockDirectory);
        state = "released";
      } catch (error) { state = "lost"; throw error; }
    },
  };
  if (process.platform === "linux") {
    try {
      waitForLockClock(lockDirectory);
    } catch (error) {
      lock.release(); // Revalidates ownership before cleaning up a failed acquisition.
      throw error;
    }
    assertHeld();
  }
  acquiredLocks.set(lock, Object.freeze({ path: lockDirectory, assertHeld }));
  return lock;
}

/** Linux can stamp a rename and restore with the original ctime within one kernel tick.
 * Before handing out the lock, observe a later tick on the same filesystem without
 * modifying the lock itself. The probe is unlinked before we start waiting. */
function waitForLockClock(lockDirectory: string): void {
  const path = join(dirname(lockDirectory), `.promi-clock-${randomUUID()}`);
  const fd = openSync(path, "wx", 0o600);
  try {
    unlinkSync(path);
    const start = fstatSync(fd, { bigint: true }).ctimeNs;
    const pause = new Int32Array(new SharedArrayBuffer(4));
    for (let attempt = 0; attempt < 64; attempt++) {
      Atomics.wait(pause, 0, 0, 1);
      writeSync(fd, ".");
      if (fstatSync(fd, { bigint: true }).ctimeNs > start) return;
    }
    throw new Error("Cannot verify profile lock: filesystem timestamps did not advance");
  } finally {
    closeSync(fd);
  }
}

function ownerFile(lockDirectory: string): string {
  return join(lockDirectory, "owner.json");
}

function readOwner(lockDirectory: string): ProfileLockOwner | undefined {
  try {
    const parsed = JSON.parse(readFileSync(ownerFile(lockDirectory), "utf8")) as unknown;
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      (parsed as { version?: unknown }).version !== 1 ||
      !Number.isInteger((parsed as { pid?: unknown }).pid) ||
      ((parsed as { pid: number }).pid < 1) ||
      typeof (parsed as { token?: unknown }).token !== "string" ||
      !(parsed as { token: string }).token ||
      typeof (parsed as { acquiredAt?: unknown }).acquiredAt !== "string"
    ) {
      return undefined;
    }
    return parsed as ProfileLockOwner;
  } catch {
    return undefined;
  }
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ESRCH"
    );
  }
}

function isAlreadyExists(error: unknown): boolean {
  return hasCode(error, "EEXIST");
}

function isNotFound(error: unknown): boolean {
  return hasCode(error, "ENOENT");
}

function hasCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}
