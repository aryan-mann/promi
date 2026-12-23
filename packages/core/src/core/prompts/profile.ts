import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, writeFileSync, type Stats } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { requiredDirectories, type AppPaths } from "@promi/config";
import { acquireProfileLock, type ProfileLock } from "../lifecycle/profile-lock.js";
import { readNativeAdmission, VAULT_CONVERSION_FENCE } from "../chats/admission.js";

/** INTERNAL to native-vault-stage-owner: ownership primitive, NOT format admission.
 * The standalone factory must admit the actual converter tuple before returning.
 * Ordinary claims/launcher admission retain their unconditional pending refusal. */
export function acquireNativeVaultStageLock(paths: AppPaths): ProfileLock {
  if (paths.coreLockDir !== join(paths.root, "core.lock")) throw refused();
  checkDirectoryChain(paths.root, paths.root);
  const root = lstatSync(paths.root);
  if (root.uid !== process.getuid!() || (root.mode & 0o077) !== 0) throw refused();
  const lock = acquireCheckedNativeLock(paths.coreLockDir, paths.root);
  try {
    // A stopped core under ANY retained launcher is not a standalone invitation.
    if (statIfPresent(join(paths.root, "launcher.lock"))) throw refused();
    return lock;
  } catch (error) {
    try { lock.release(); } catch { /* No foreign-owner cleanup. */ }
    throw error;
  }
}


const identity = '{"format":"promi-native-sqlite","version":1}\n';
const refused = () => new Error("Unsafe native profile path; no store was opened");
function absent(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
function statIfPresent(path: string): Stats | undefined {
  try { return lstatSync(path); } catch (error) { if (absent(error)) return undefined; throw error; }
}

/** Path-based checks, not descriptor-relative traversal or isolation from malicious same-UID
 * replacement. Validate the ENTIRE existing chain before creating any missing component.
 * Root-owned sticky temporary parents are supported for real scratch profiles. */
function checkDirectoryChain(path: string, privateRoot?: string): void {
  if (!process.getuid || !isAbsolute(path) || resolve(path) !== path) throw refused();
  const chain: string[] = [];
  for (let cursor = path;; cursor = dirname(cursor)) { chain.unshift(cursor); if (dirname(cursor) === cursor) break; }
  for (const entry of chain) {
    const stat = statIfPresent(entry);
    if (!stat) continue;
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw refused();
    if (entry === privateRoot) {
      if (stat.uid !== process.getuid() || (stat.mode & 0o022) !== 0) throw refused();
    } else {
      if (stat.uid !== 0 && stat.uid !== process.getuid()) throw refused();
      if ((stat.mode & 0o022) !== 0 && !(stat.uid === 0 && (stat.mode & 0o1000) !== 0)) throw refused();
    }
    if (realpathSync(entry) !== entry) throw refused();
  }
}
function createDirectoryChain(path: string, privateRoot?: string): void {
  checkDirectoryChain(path, privateRoot);
  if (!statIfPresent(path)) {
    const parent = dirname(path);
    if (parent !== path) createDirectoryChain(parent, privateRoot);
    mkdirSync(path, { mode: 0o700 });
  }
  checkDirectoryChain(path, privateRoot);
}

/** Strict format admission, not launcher-lifetime admission. No shared/required directory
 * or root chmod before this succeeds. Launchers must use acquireNativeLauncherProfile
 * before writing metadata; a released format claim alone does not serialize writers. */
export function claimNativeProfile(paths: Pick<AppPaths, "root" | "coreLockDir" | "databaseFile" | "nativeConversationsFile">): ProfileLock {
  if (paths.coreLockDir !== join(paths.root, "core.lock")) throw refused();
  checkDirectoryChain(paths.root, paths.root);
  validateNativeLockPath(paths.coreLockDir, paths.root);
  createDirectoryChain(paths.root, paths.root);
  const lock = acquireCheckedNativeLock(paths.coreLockDir, paths.root);
  try { assertNativeProfile(paths); return lock; }
  catch (error) { try { lock.release(); } catch { /* Preserve original refusal. */ } throw error; }
}

/** Validate canonical paths and bounded, private, single-link owner files BEFORE the
 * actual runtime primitive's path-based owner read (including its release read).
 * Same-UID replacement between checks and primitive calls is not solved by Node paths. */
function validateNativeLockPath(path: string, root: string): void {
  checkDirectoryChain(path, root);
  const directory = statIfPresent(path);
  if (!directory) return;
  if (directory.uid !== process.getuid!() || (directory.mode & 0o077) !== 0) throw refused();
  const ownerPath = join(path, "owner.json");
  const owner = statIfPresent(ownerPath);
  if (!owner || !owner.isFile() || owner.isSymbolicLink() || owner.uid !== process.getuid!() || owner.nlink !== 1 || (owner.mode & 0o077) !== 0 || owner.size > 4096) throw refused();
  const reader = openSync(ownerPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(reader);
    if (!stat.isFile() || stat.dev !== owner.dev || stat.ino !== owner.ino || stat.uid !== process.getuid!() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0 || stat.size > 4096) throw refused();
    const value = JSON.parse(readFileSync(reader, "utf8")) as { version?: unknown; pid?: unknown; token?: unknown; acquiredAt?: unknown } | null;
    if (!value || value.version !== 1 || !Number.isSafeInteger(value.pid) || (value.pid as number) < 1 || typeof value.token !== "string" || !/^[A-Za-z0-9_-]{1,128}$/u.test(value.token) || typeof value.acquiredAt !== "string" || value.acquiredAt.length > 128) throw refused();
  } catch { throw refused(); } finally { closeSync(reader); }
}

function acquireCheckedNativeLock(path: string, root: string): ProfileLock {
  validateNativeLockPath(path, root);
  const lock = acquireProfileLock(path); // The authoritative factory, real PID/liveness/token.
  const assertCurrent = lock.assertCurrent.bind(lock);
  const release = lock.release.bind(lock);
  let released = false, lost = false;
  // Same nominal factory object, with native's stricter chain policy retained.
  const assertNativeHeld = () => {
    if (lost || released) throw refused();
    try { assertCurrent(); validateNativeLockPath(path, root); }
    catch (error) { lost = true; throw error; }
  };
  lock.assertCurrent = assertNativeHeld;
  lock.release = () => {
    if (released) return;
    assertNativeHeld();
    try { release(); released = true; } catch (error) { lost = true; throw error; }
  };
  return lock;
}

/** Genuine parent-owned metadata writer lease. Format selection happens under core.lock
 * FIRST. Only then may launcher.lock be created; it is NOT an unmarked-root exemption.
 * Both claims overlap until launcher ownership is secured; core is free before return.
 * Fail-fast, not a queue: a concurrent short core-format probe can cause benign startup
 * refusal of the real core child. Stop/cleanup, then retry; never kill the probe owner. */
export function acquireNativeLauncherProfile(paths: AppPaths): ProfileLock {
  const launcherPath = join(paths.root, "launcher.lock");
  // Validate ALL launcher/app roots before even creating the root/format marker.
  for (const directory of [...requiredDirectories(paths), paths.sharedAgentsDir, paths.runtimeDir, paths.pwaIdentityDir, join(paths.root, "lifecycle")]) {
    checkDirectoryChain(directory, paths.root);
  }
  validateNativeLockPath(paths.coreLockDir, paths.root);
  validateNativeLockPath(launcherPath, paths.root);
  const core = claimNativeProfile(paths);
  let launcher: ProfileLock | undefined;
  try {
    launcher = acquireCheckedNativeLock(launcherPath, paths.root);
    core.release();
    return launcher;
  } catch (error) {
    try { launcher?.release(); } catch { /* Preserve original refusal; never remove foreign claims. */ }
    try { core.release(); } catch { /* Preserve original refusal. */ }
    throw error;
  }
}

/** Validate all required/shared directory chains before mkdir/chmod, then create them safely.
 * Call only after claimNativeProfile. Existing private data files are validated by their owners. */
export function createNativeProfileDirectories(paths: Pick<AppPaths, "root">, directories: readonly string[]): void {
  for (const path of directories) checkDirectoryChain(path, paths.root);
  for (const path of directories) createDirectoryChain(path, paths.root);
}

/** Call ONLY after acquiring the actual profile lock and BEFORE opening/migrating stores.
 * This is a profile-format marker, never conversation truth or an execution grant.
 * Unmarked means empty, not merely SQL-less. Unknown files and even empty legacy directories
 * refuse: no auth/config/cache/trust/plugin/password/account state is implicitly adopted. */
export function assertNativeProfile(paths: Pick<AppPaths, "root" | "databaseFile" | "nativeConversationsFile">): void {
  checkDirectoryChain(paths.root, paths.root);
  const assertPrivateRoot = () => {
    const root = statIfPresent(paths.root);
    if (!root || !root.isDirectory() || root.uid !== process.getuid!() || (root.mode & 0o077) !== 0) {
      throw new Error("Native profile directory must be private; no store was opened");
    }
  };
  if (statIfPresent(join(paths.root, "offline-migration.pending")) || statIfPresent(join(paths.root, VAULT_CONVERSION_FENCE))) throw new Error("Offline migration is incomplete; no store was opened");
  const marker = join(paths.root, "native-profile.v1.json");
  let reader: number | undefined;
  try { reader = openSync(marker, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) {
    if (!absent(error)) throw new Error("Native profile identity is unreadable; no store was opened");
  }
  if (reader !== undefined) {
    try {
      const stat = fstatSync(reader);
      if (!stat.isFile() || stat.uid !== process.getuid!() || stat.nlink !== 1 || stat.size > 4096 || (stat.mode & 0o077) !== 0) {
        throw new Error("Native profile identity is invalid; no store was opened");
      }
    } finally { closeSync(reader); }
    assertPrivateRoot();
    readNativeAdmission(paths.root); // Exact v1 OR strict bound v2; never an optional companion.
    // A valid identity is not permission to import a legacy JSONL chat index either.
    if (statIfPresent(join(paths.root, "chats.json"))) throw new Error("Legacy chat index present. Use a fresh profile for native v1; legacy files were not imported.");
    return;
  }
  // Enumerate rather than maintaining a denylist: covers unknown future private state and
  // dangling symlinks as well as legacy SQL-less profiles. Only the actual held lock is inert.
  if (readdirSync(paths.root).some(name => name !== "core.lock")) {
    throw new Error("Existing unmarked profile requires explicit migration. Use a fresh native profile; no store was opened");
  }
  // Preserve the unmarked-nonempty migration refusal before any private-root mutation.
  assertPrivateRoot();
  const writer = openSync(marker, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { writeFileSync(writer, identity); fsyncSync(writer); } finally { closeSync(writer); }
  const directory = openSync(paths.root, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { fsyncSync(directory); } finally { closeSync(directory); }
}
