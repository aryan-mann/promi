import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { createAppPaths } from "@promi/config";
import { afterEach, describe, expect, it } from "vitest";

import { listDatabaseBackups, pruneDatabaseBackups, restoreDatabaseBackup } from "../src/scripts/migration/database-restore.js";
import { acquireProfileLock } from "../src/core/lifecycle/profile-lock.js";
import { PROMI_DATABASE_VERSION } from "../src/core/chats/session-store.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function profile() {
  const root = mkdtempSync(join(tmpdir(), "promi-restore-"));
  roots.push(root);
  const paths = createAppPaths({ env: { PROMI_PROFILE_HOME: root } });
  mkdirSync(paths.databaseBackupDir, { recursive: true });
  return paths;
}

function database(file: string, version: number, marker: string): void {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("CREATE TABLE marker (value TEXT)");
  db.prepare("INSERT INTO marker VALUES (?)").run(marker);
  db.exec(`PRAGMA user_version = ${String(version)}`);
  db.close();
}

function read(file: string): { version: number; marker: string } {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const version = (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
    const marker = (db.prepare("SELECT value FROM marker").get() as { value: string }).value;
    return { version, marker };
  } finally {
    db.close();
  }
}

describe("database backup restore", () => {
  it("lists backups, restores one and keeps the replaced database as another backup", () => {
    const paths = profile();
    const name = `promi-v23-before-v${String(PROMI_DATABASE_VERSION)}-20260101T000000Z-x.sqlite`;
    database(join(paths.databaseBackupDir, name), 23, "old");
    database(paths.databaseFile, PROMI_DATABASE_VERSION, "current");
    writeFileSync(join(paths.databaseBackupDir, "notes.txt"), "not a backup");
    expect(listDatabaseBackups(paths)).toMatchObject([{ name, version: 23 }]);

    const result = restoreDatabaseBackup(paths, name);
    expect(existsSync(`${paths.databaseFile}-wal`)).toBe(false);
    expect(read(paths.databaseFile)).toEqual({ version: 23, marker: "old" });
    expect(result.previous).toMatch(new RegExp(`promi-v${String(PROMI_DATABASE_VERSION)}-before-restore-`));
    expect(read(result.previous ?? "")).toEqual({ version: PROMI_DATABASE_VERSION, marker: "current" });
    expect(listDatabaseBackups(paths).map((backup) => backup.name).sort()).toHaveLength(2);
    // The lock is released afterwards, so Promi can start.
    acquireProfileLock(paths.coreLockDir).release();
  });

  it("refuses while Promi has the profile open, and changes nothing", () => {
    const paths = profile();
    const name = "promi-v23-before-v25-a.sqlite";
    database(join(paths.databaseBackupDir, name), 23, "old");
    database(paths.databaseFile, PROMI_DATABASE_VERSION, "current");
    const running = acquireProfileLock(paths.coreLockDir);
    try {
      expect(() => restoreDatabaseBackup(paths, name)).toThrow(/^Stop Promi before restoring a backup\. Promi profile is already open by process/u);
    } finally {
      running.release();
    }
    expect(read(paths.databaseFile)).toEqual({ version: PROMI_DATABASE_VERSION, marker: "current" });
    expect(listDatabaseBackups(paths)).toHaveLength(1);
  });

  it("refuses paths, damaged copies and copies from a newer Promi", () => {
    const paths = profile();
    database(paths.databaseFile, PROMI_DATABASE_VERSION, "current");
    const before = readFileSync(paths.databaseFile);
    expect(() => restoreDatabaseBackup(paths, "../promi.sqlite")).toThrow("is not the name of a Promi database backup");
    expect(() => restoreDatabaseBackup(paths, "promi-v1-before-v25-missing.sqlite")).toThrow("No database backup named");
    writeFileSync(join(paths.databaseBackupDir, "promi-v1-before-v25-broken.sqlite"), "not a database");
    expect(() => restoreDatabaseBackup(paths, "promi-v1-before-v25-broken.sqlite")).toThrow("is not a usable Promi database backup");
    database(join(paths.databaseBackupDir, "promi-v99-before-v100-future.sqlite"), PROMI_DATABASE_VERSION + 1, "future");
    expect(() => restoreDatabaseBackup(paths, "promi-v99-before-v100-future.sqlite")).toThrow("newer than this Promi");
    expect(listDatabaseBackups(paths)).toEqual([]);
    expect(readFileSync(paths.databaseFile).equals(before)).toBe(true);
  });
});

describe("database backup pruning", () => {
  it("keeps the newest copies, leaves other files alone and refuses while Promi runs", () => {
    const paths = profile();
    const names = [1, 2, 3, 4, 5].map((day) => `promi-v23-before-v25-2026010${String(day)}T000000Z-${String(day)}.sqlite`);
    names.forEach((name, index) => {
      const file = join(paths.databaseBackupDir, name);
      database(file, 23, name);
      const time = new Date(Date.UTC(2026, 0, index + 1));
      utimesSync(file, time, time);
    });
    writeFileSync(join(paths.databaseBackupDir, "promi-v1-before-v25-broken.sqlite"), "not a database");
    writeFileSync(join(paths.databaseBackupDir, "notes.txt"), "mine");

    const running = acquireProfileLock(paths.coreLockDir);
    try {
      expect(() => pruneDatabaseBackups(paths, 1)).toThrow(/^Stop Promi before pruning backups\./u);
    } finally {
      running.release();
    }
    expect(listDatabaseBackups(paths)).toHaveLength(5);
    for (const keep of [0, -1, 1.5, Number.NaN]) expect(() => pruneDatabaseBackups(paths, keep)).toThrow("Keep at least 1");

    const result = pruneDatabaseBackups(paths, 2);
    expect(result.kept.map((backup) => backup.name)).toEqual([names[4], names[3]]);
    expect(result.removed.map((backup) => backup.name)).toEqual([names[2], names[1], names[0]]);
    expect(result.freedBytes).toBeGreaterThan(0);
    // The removed copies are gone with their write-ahead-log sidecars; everything else stays.
    const left = readdirSync(paths.databaseBackupDir);
    expect(left.filter((name) => names.slice(0, 3).some((removed) => name.startsWith(removed)))).toEqual([]);
    expect(left).toEqual(expect.arrayContaining(["notes.txt", "promi-v1-before-v25-broken.sqlite", names[3], names[4]]));
    expect(pruneDatabaseBackups(paths).removed).toEqual([]);
  });
});
