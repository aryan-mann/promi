import { constants, closeSync, fstatSync, lstatSync, mkdirSync, openSync, realpathSync, type Stats } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

const unsafe = () => new Error("Unsafe SQLite file boundary; review the private profile files before retrying.");
function absent(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
function valid(stat: Stats): void {
  if (!process.getuid || !stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid()
    || (stat.mode & 0o7777) !== 0o600) throw unsafe();
}
function same(a: Stats, b: Stats): boolean { return a.dev === b.dev && a.ino === b.ino; }

/**
 * Private POSIX leaves only. This is NOT an openat sandbox: ancestors and the private directory
 * namespace must be trusted. Node SQLite cannot accept our fd or expose its own fd. Holding and
 * comparing a no-follow descriptor detects ordinary replacements but cannot bind SQLite's inode
 * against a malicious same-UID replacement-and-restore race. Never use /dev/fd: sidecars need the
 * real SQLite basename. Missing sidecars are left to SQLite, which inherits the database's 0600.
 */
export function prepareSqliteFile(input: string, readOnly = false): { path: string; assertUnchanged(): void; close(): void } {
  if (!input || input === ":memory:" || typeof constants.O_NOFOLLOW !== "number" || !process.getuid) throw unsafe();
  const path = resolve(input);
  if (!readOnly) mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  function directory(): void {
    const stat = lstatSync(dirname(path));
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid!()
      || (stat.mode & 0o077) !== 0) throw unsafe();
  }
  directory();
  const held: { path: string; fd: number; stat: Stats }[] = [];
  function close(): void { for (const item of held.splice(0)) closeSync(item.fd); }
  function inspect(leaf: string): void {
    let before: Stats;
    try { before = lstatSync(leaf); } catch (error) { if (absent(error)) return; throw error; }
    valid(before);
    const fd = openSync(leaf, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd); valid(stat);
      if (!same(before, stat)) throw unsafe();
      held.push({ path: leaf, fd, stat });
    } catch (error) { closeSync(fd); throw error; }
  }
  function assertUnchanged(): void {
    directory();
    for (const item of held) {
      if (item.path !== path) continue; // SQLite may legitimately remove/recreate its sidecars.
      const current = lstatSync(item.path); valid(current); valid(fstatSync(item.fd));
      if (!same(current, item.stat)) throw unsafe();
    }
    // Also check sidecars that appeared since preparation, without requiring them to persist.
    for (const leaf of [`${path}-journal`, `${path}-wal`, `${path}-shm`]) {
      try { valid(lstatSync(leaf)); } catch (error) { if (!absent(error)) throw error; }
    }
  }
  try {
    // Check *all* existing leaves before creation or any SQLite operation.
    for (const leaf of [path, `${path}-journal`, `${path}-wal`, `${path}-shm`]) inspect(leaf);
    if (!held.some(item => item.path === path)) {
      if (readOnly) throw unsafe();
      const fd = openSync(path, constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      try { const stat = fstatSync(fd); valid(stat); held.push({ path, fd, stat }); }
      catch (error) { closeSync(fd); throw error; }
    }
    assertUnchanged();
    return { path, assertUnchanged, close };
  } catch (error) { close(); throw error; }
}

/** SQLite permits VACUUM INTO an existing empty file; reserve it privately before copying. */
export function vacuumPrivateSqliteBackup(database: DatabaseSync, path: string): void {
  // The random backup name must be new, including no dangling symlink.
  try { lstatSync(path); throw unsafe(); } catch (error) { if (!absent(error)) throw error; }
  const boundary = prepareSqliteFile(path);
  try {
    boundary.assertUnchanged();
    database.exec(`VACUUM INTO '${boundary.path.replaceAll("'", "''")}'`);
    boundary.assertUnchanged();
  } finally { boundary.close(); }
}

/** No mutating PRAGMA/schema work until the post-open path checks have completed. */
export function openPrivateSqliteDatabase(path: string, options: { readOnly?: boolean; timeout?: number } = {}): DatabaseSync {
  const boundary = prepareSqliteFile(path, options.readOnly);
  let database: DatabaseSync | undefined;
  try {
    database = new DatabaseSync(boundary.path, { timeout: options.timeout ?? 5_000, readOnly: options.readOnly ?? false });
    boundary.assertUnchanged();
    const main = database.prepare("PRAGMA database_list").all().find(row => row.name === "main");
    if (typeof main?.file !== "string" || realpathSync(main.file) !== realpathSync(boundary.path)) throw unsafe();
    boundary.assertUnchanged();
    // Filename agreement is NOT proof of the SQLite handle's inode (Node exposes no such fd).
    return database;
  } catch (error) { database?.close(); throw error; }
  finally { boundary.close(); }
}
