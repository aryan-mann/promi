import { randomUUID } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { AppPaths } from "@promi/config";

import { acquireProfileLock } from "../../core/lifecycle/profile-lock.js";
import { PROMI_DATABASE_VERSION } from "../../core/chats/session-store.js";

const BACKUP_NAME = /^promi-v(\d{1,4})-before-[A-Za-z0-9-]+\.sqlite$/u;

export interface DatabaseBackup {
  /** File name inside the profile's database backup folder; pass it to restore. */
  readonly name: string;
  readonly path: string;
  /** Schema version recorded inside the copy. */
  readonly version: number;
  readonly modifiedAt: string;
  readonly bytes: number;
}

export interface DatabaseRestoreResult {
  readonly restored: DatabaseBackup;
  /** A verified copy of the database that the restore replaced, or undefined when there was none. */
  readonly previous?: string;
}

type RestorePaths = Pick<AppPaths, "databaseFile" | "databaseBackupDir" | "coreLockDir">;

/** The verified database copies Promi made before upgrades or restores, newest first. */
export function listDatabaseBackups(paths: Pick<AppPaths, "databaseBackupDir">): DatabaseBackup[] {
  if (!existsSync(paths.databaseBackupDir)) return [];
  const backups: DatabaseBackup[] = [];
  for (const name of readdirSync(paths.databaseBackupDir)) {
    if (!BACKUP_NAME.test(name)) continue;
    try {
      backups.push(inspectBackup(paths.databaseBackupDir, name));
    } catch {
      // Unreadable or damaged copies are not offered; restoring one names the problem.
    }
  }
  return backups.sort((left, right) => right.modifiedAt.localeCompare(left.modifiedAt) || right.name.localeCompare(left.name));
}

/**
 * Put a backup back as the profile database. Promi must be stopped: the profile lock is taken for the
 * whole operation. The database being replaced is first saved as another verified backup, so a restore
 * can itself be undone. Chat transcripts are separate files and are not changed.
 */
export function restoreDatabaseBackup(paths: RestorePaths, name: string): DatabaseRestoreResult {
  if (basename(name) !== name || !BACKUP_NAME.test(name)) {
    throw new Error(`${name} is not the name of a Promi database backup; run \`promi backups\` to list them`);
  }
  let lock;
  try {
    lock = acquireProfileLock(paths.coreLockDir);
  } catch (error) {
    throw new Error(`Stop Promi before restoring a backup. ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    const backup = inspectBackup(paths.databaseBackupDir, name);
    const previous = existsSync(paths.databaseFile) ? saveCurrentDatabase(paths) : undefined;
    const staged = `${paths.databaseFile}.restore-${randomUUID()}.tmp`;
    try {
      copyFileSync(backup.path, staged);
      chmodSync(staged, 0o600);
      verify(staged, backup.version);
      // A leftover write-ahead log belongs to the replaced database and must not be replayed onto the copy.
      rmSync(`${paths.databaseFile}-wal`, { force: true });
      rmSync(`${paths.databaseFile}-shm`, { force: true });
      renameSync(staged, paths.databaseFile);
    } finally {
      rmSync(staged, { force: true });
    }
    return { restored: backup, ...(previous ? { previous } : {}) };
  } finally {
    lock.release();
  }
}

function inspectBackup(directory: string, name: string): DatabaseBackup {
  const path = join(directory, name);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat?.isFile()) throw new Error(`No database backup named ${name} in ${directory}`);
  let version: number;
  try {
    version = verify(path);
  } catch (error) {
    throw new Error(`${name} is not a usable Promi database backup: ${error instanceof Error ? error.message : String(error)}`);
  }
  return { name, path, version, modifiedAt: stat.mtime.toISOString(), bytes: stat.size };
}

/** Check a database file is intact and of a version this Promi can open; returns that version. */
function verify(file: string, expectedVersion?: number): number {
  const database = new DatabaseSync(file, { readOnly: true });
  try {
    const check = database.prepare("PRAGMA quick_check").get() as { quick_check?: string } | undefined;
    if (check?.quick_check !== "ok") throw new Error(`integrity check failed (${String(check?.quick_check)})`);
    const row = database.prepare("PRAGMA user_version").get() as { user_version?: number } | undefined;
    const version = row?.user_version ?? 0;
    if (version > PROMI_DATABASE_VERSION) {
      throw new Error(`it is database version ${String(version)}, newer than this Promi (${String(PROMI_DATABASE_VERSION)})`);
    }
    if (expectedVersion !== undefined && version !== expectedVersion) throw new Error("the copy changed while restoring");
    return version;
  } finally {
    database.close();
  }
}

function saveCurrentDatabase(paths: RestorePaths): string {
  mkdirSync(paths.databaseBackupDir, { recursive: true, mode: 0o700 });
  chmodSync(paths.databaseBackupDir, 0o700);
  const database = new DatabaseSync(paths.databaseFile, { timeout: 5_000 });
  try {
    const row = database.prepare("PRAGMA user_version").get() as { user_version?: number } | undefined;
    const version = row?.user_version ?? 0;
    const timestamp = new Date().toISOString().replaceAll(/[^0-9TZ]/g, "");
    const file = join(paths.databaseBackupDir, `promi-v${String(version)}-before-restore-${timestamp}-${randomUUID()}.sqlite`);
    database.exec(`VACUUM INTO '${file.replaceAll("'", "''")}'`);
    chmodSync(file, 0o600);
    verify(file, version);
    return file;
  } finally {
    database.close();
  }
}

export interface DatabasePruneResult {
  readonly kept: readonly DatabaseBackup[];
  readonly removed: readonly DatabaseBackup[];
  readonly freedBytes: number;
}

/** Most copies `promi prune-backups` keeps when no `--keep` is given. */
export const DEFAULT_KEPT_BACKUPS = 3;

/**
 * Delete all but the newest `keep` usable database copies. Promi must be stopped (the profile lock is
 * held throughout), so no upgrade or restore is writing or reading a copy at the same time. Files that
 * are not usable copies are left alone, and at least one copy is always kept.
 */
export function pruneDatabaseBackups(
  paths: Pick<AppPaths, "databaseBackupDir" | "coreLockDir">,
  keep = DEFAULT_KEPT_BACKUPS,
): DatabasePruneResult {
  if (!Number.isInteger(keep) || keep < 1 || keep > 1_000) {
    throw new Error(`Keep at least 1 and at most 1000 backups (got ${String(keep)})`);
  }
  let lock;
  try {
    lock = acquireProfileLock(paths.coreLockDir);
  } catch (error) {
    throw new Error(`Stop Promi before pruning backups. ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    const backups = listDatabaseBackups(paths);
    const kept = backups.slice(0, keep);
    const removed = backups.slice(keep);
    for (const backup of removed) {
      rmSync(backup.path);
      // Sidecar files SQLite may have left beside a copy opened in write-ahead-log mode.
      rmSync(`${backup.path}-wal`, { force: true });
      rmSync(`${backup.path}-shm`, { force: true });
    }
    return { kept, removed, freedBytes: removed.reduce((total, backup) => total + backup.bytes, 0) };
  } finally {
    lock.release();
  }
}
