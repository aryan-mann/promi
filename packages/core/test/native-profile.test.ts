import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { createAppPaths } from "@promi/config";
import { acquireProfileLock } from "../src/core/lifecycle/profile-lock.js";
import { assertNativeProfile } from "../src/core/prompts/profile.js";

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "promi-native-profile-")));
  const paths = createAppPaths({ home: join(root, "home"), env: { PROMI_PROFILE_HOME: join(root, "profile") } });
  mkdirSync(paths.root, { recursive: true, mode: 0o700 });
  const lock = acquireProfileLock(paths.coreLockDir);
  return { root, paths, marker: join(paths.root, "native-profile.v1.json"), close() { lock.release(); rmSync(root, { recursive: true, force: true }); } };
}

it.each(["metadata", "native"] as const)("refuses an unmarked %s SQLite profile before any migration or data change", kind => {
  const f = fixture();
  try {
    const file = kind === "metadata" ? f.paths.databaseFile : f.paths.nativeConversationsFile;
    const db = new DatabaseSync(file);
    db.exec("CREATE TABLE fixture_original(value TEXT); INSERT INTO fixture_original VALUES ('UNMODIFIED_FIXTURE_DATA'); PRAGMA user_version=1;"); db.close();
    const before = readFileSync(file);
    expect(() => assertNativeProfile(f.paths)).toThrow("requires explicit migration");
    expect(readFileSync(file)).toEqual(before);
    expect(existsSync(f.marker)).toBe(false);
    expect(existsSync(f.paths.vaultFile)).toBe(false);
    expect(existsSync(f.paths.nativeModelsCacheFile)).toBe(false);
  } finally { f.close(); }
});

it("durably marks only a fresh profile and permits an idempotent marked restart", () => {
  const f = fixture();
  try {
    assertNativeProfile(f.paths);
    const before = readFileSync(f.marker);
    expect(statSync(f.marker).mode & 0o777).toBe(0o600);
    expect(JSON.parse(before.toString())).toEqual({ format: "promi-native-sqlite", version: 1 });
    const db = new DatabaseSync(f.paths.databaseFile); db.exec("CREATE TABLE fixture_unchanged(value TEXT);"); db.close();
    const database = readFileSync(f.paths.databaseFile);
    assertNativeProfile(f.paths);
    expect(readFileSync(f.marker)).toEqual(before);
    expect(readFileSync(f.paths.databaseFile)).toEqual(database);
  } finally { f.close(); }
});

it("refuses a broadly readable fresh or marked root consistently without writing or repairing it", () => {
  const f = fixture();
  try {
    chmodSync(f.paths.root, 0o755);
    expect(() => assertNativeProfile(f.paths)).toThrow("must be private");
    expect(existsSync(f.marker)).toBe(false); expect(statSync(f.paths.root).mode & 0o777).toBe(0o755);
    chmodSync(f.paths.root, 0o700); assertNativeProfile(f.paths);
    const before = readFileSync(f.marker);
    chmodSync(f.paths.root, 0o755);
    expect(() => assertNativeProfile(f.paths)).toThrow("must be private");
    expect(readFileSync(f.marker)).toEqual(before); expect(statSync(f.paths.root).mode & 0o777).toBe(0o755);
  } finally { chmodSync(f.paths.root, 0o700); f.close(); }
});

it("refuses malformed, broadly readable, symlinked and hardlinked identity without repairing it", () => {
  const f = fixture();
  try {
    writeFileSync(f.marker, "malformed", { mode: 0o600 });
    expect(() => assertNativeProfile(f.paths)).toThrow("invalid");
    expect(readFileSync(f.marker, "utf8")).toBe("malformed"); rmSync(f.marker);
    assertNativeProfile(f.paths); chmodSync(f.marker, 0o644);
    expect(() => assertNativeProfile(f.paths)).toThrow("invalid");
    chmodSync(f.marker, 0o600);
    const other = join(f.root, "identity-copy"); linkSync(f.marker, other);
    expect(() => assertNativeProfile(f.paths)).toThrow("invalid");
    rmSync(f.marker); symlinkSync(other, f.marker);
    expect(() => assertNativeProfile(f.paths)).toThrow("unreadable");
    expect(JSON.parse(readFileSync(other, "utf8"))).toEqual({ format: "promi-native-sqlite", version: 1 });
  } finally { f.close(); }
});
