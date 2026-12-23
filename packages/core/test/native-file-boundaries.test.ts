import { execFileSync } from "node:child_process";
import { chmodSync, chownSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { openNodeSqliteStorage, openPrivateSqliteDatabase, prepareSqliteFile } from "@promi/runtime/node";
import { afterEach, describe, expect, it } from "vitest";
import { SessionStore, PROMI_DATABASE_VERSION } from "../src/core/chats/session-store.js";
import { AutomationStore } from "../src/features/automations/store.js";
import { ToolPolicyStore } from "../src/core/security/tool-policies.js";
import { NativePolicyEpochs } from "../src/core/security/policy-epochs.js";
import { ReviewStore } from "../src/features/review/store.js";
import { readSettingsJson, writeSettingsFileDurably } from "../src/core/config/settings-file.js";
import { stripNativeProductRoleSchemaForLegacyFixture } from "./strip-native-product-role-schema-for-legacy-fixture.js";

const roots: string[] = [];
function scratch(): string { const root = mkdtempSync(join(tmpdir(), "promi-file-boundary-")); roots.push(root); return root; }
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function snapshot(path: string) { return { bytes: readFileSync(path), mode: lstatSync(path).mode }; }
const linkKinds = ["symbolic", "hard"] as const;
function link(kind: typeof linkKinds[number], target: string, leaf: string) {
  if (kind === "symbolic") symlinkSync(target, leaf); else linkSync(target, leaf);
}

// Real filesystem/Node SQLite and actual SDK storage. No driver or uid mocks.
describe("private database leaf boundaries", () => {
  for (const kind of linkKinds) for (const suffix of ["", "-journal", "-wal", "-shm"]) {
    it(`refuses ${kind} ${suffix || "database"} in actual product and native openers without touching its target`, async () => {
      const root = scratch(), file = join(root, "promi.sqlite"), target = join(root, "external");
      SessionStore.load(file).close();
      writeFileSync(target, "not a database; private external bytes", { mode: 0o600 });
      if (!suffix) unlinkSync(file);
      link(kind, target, file + suffix);
      const before = snapshot(target);
      expect(() => SessionStore.load(file)).toThrow();
      await expect(openNodeSqliteStorage(file)).rejects.toThrow();
      for (const open of [
        () => new ToolPolicyStore(file), () => new AutomationStore(file),
        () => new NativePolicyEpochs(file), () => new ReviewStore(file),
      ]) expect(open).toThrow();
      expect(snapshot(target)).toEqual(before);
    });
  }

  it("privately creates and reopens both real stores, retaining product metadata", async () => {
    const root = scratch(), file = join(root, "promi.sqlite"), native = join(root, "native.sqlite");
    let store = SessionStore.load(file);
    store.upsert({ id: "kept", title: "Kept", kind: "chat", sessionFile: "", createdAt: 1, updatedAt: 1 });
    store.close(); store = SessionStore.load(file);
    expect(store.get("kept")?.title).toBe("Kept"); store.close();
    let storage = await openNodeSqliteStorage(native); await storage.close(BACKGROUND_CONTEXT);
    storage = await openNodeSqliteStorage(native); await storage.close(BACKGROUND_CONTEXT);
    expect(lstatSync(file).mode & 0o777).toBe(0o600);
    expect(lstatSync(native).mode & 0o777).toBe(0o600);
  });

  it("keeps legacy migration and verified read-only backup semantics", () => {
    const root = scratch(), file = join(root, "promi.sqlite"), backups = join(root, "backups");
    const initial = SessionStore.load(file);
    initial.upsert({ id: "old", title: "Before", kind: "chat", sessionFile: "", createdAt: 1, updatedAt: 1 }); initial.close();
    const old = new DatabaseSync(file);
    stripNativeProductRoleSchemaForLegacyFixture(old);
    old.exec("ALTER TABLE projects DROP COLUMN snoozed_till; PRAGMA user_version = 23"); old.close();
    const migrated = SessionStore.load(file, undefined, { backupDirectory: backups });
    expect(migrated.get("old")?.title).toBe("Before"); migrated.close();
    const backup = join(backups, readdirSync(backups)[0]!);
    const before = snapshot(backup), reader = openPrivateSqliteDatabase(backup, { readOnly: true });
    expect(reader.prepare("PRAGMA user_version").get()?.user_version).toBe(23);
    expect(() => reader.exec("CREATE TABLE forbidden (x)")).toThrow(); reader.close();
    expect(snapshot(backup)).toEqual(before);
    const current = openPrivateSqliteDatabase(file, { readOnly: true });
    expect(current.prepare("PRAGMA user_version").get()?.user_version).toBe(PROMI_DATABASE_VERSION); current.close();
  });

  it("rejects public-mode databases and sidecars instead of chmodding them", async () => {
    for (const suffix of ["", "-journal", "-wal", "-shm"]) {
      const root = scratch(), file = join(root, "promi.sqlite"); SessionStore.load(file).close();
      if (suffix) writeFileSync(file + suffix, "external fixture", { mode: 0o600 });
      chmodSync(file + suffix, 0o644); const before = snapshot(file + suffix);
      expect(() => SessionStore.load(file)).toThrow();
      await expect(openNodeSqliteStorage(file)).rejects.toThrow();
      expect(snapshot(file + suffix)).toEqual(before);
    }
  });

  it("detects a persistent path replacement while the held fd remains open", () => {
    const root = scratch(), file = join(root, "db");
    const boundary = prepareSqliteFile(file);
    try {
      unlinkSync(file); writeFileSync(file, "", { mode: 0o600 });
      expect(() => boundary.assertUnchanged()).toThrow();
    } finally { boundary.close(); }
  });

  it("does not create absent read-only databases", () => {
    const file = join(scratch(), "absent");
    expect(() => openPrivateSqliteDatabase(file, { readOnly: true })).toThrow();
    expect(() => lstatSync(file)).toThrow();
  });

  it.skipIf(!process.getuid || process.getuid() !== 0)("rejects a real foreign-owner file before opening it", () => {
    const file = join(scratch(), "foreign"); writeFileSync(file, "foreign", { mode: 0o600 }); chownSync(file, 65534, 65534);
    const before = snapshot(file);
    expect(() => SessionStore.load(file)).toThrow(); expect(readSettingsJson(file).kind).toBe("unreadable");
    expect(snapshot(file)).toEqual(before);
  });

  it("rejects directories and FIFOs without a blocking read/open", async () => {
    // Fixture-only system utility: no app/core/profile/model process. Nothing executes during proposal creation.
    const root = scratch(), directory = join(root, "directory"), fifo = join(root, "fifo");
    mkdirSync(directory, { mode: 0o700 }); execFileSync("mkfifo", ["-m", "600", fifo]);
    for (const file of [directory, fifo]) {
      expect(readSettingsJson(file).kind).toBe("unreadable");
      expect(() => SessionStore.load(file)).toThrow();
      await expect(openNodeSqliteStorage(file)).rejects.toThrow();
    }
  });
});

describe("public editable JSON settings", () => {
  for (const kind of linkKinds) it(`refuses ${kind} config/trust leaves without changing bytes or mode`, () => {
    const root = scratch(), target = join(root, "external");
    writeFileSync(target, '{"secret":"do not report me"}', { mode: 0o644 });
    for (const name of ["config.json", "trusted-directories.json"]) {
      const file = join(root, name); link(kind, target, file); const before = snapshot(target);
      expect(readSettingsJson(file).kind).toBe("unreadable");
      expect(() => writeSettingsFileDurably(file, "{}\n")).toThrow();
      expect(snapshot(target)).toEqual(before);
    }
  });

  it("distinguishes missing, dangling, invalid and repaired regular 0644 config without disclosing content", () => {
    const root = scratch(), file = join(root, "config.json");
    expect(readSettingsJson(file)).toEqual({ kind: "missing" });
    symlinkSync(join(root, "absent-target"), file);
    expect(readSettingsJson(file).kind).toBe("unreadable"); unlinkSync(file);
    writeFileSync(file, '{"SECRET_STRING_DO_NOT_LEAK":', { mode: 0o644 });
    expect(readSettingsJson(file).kind).toBe("unreadable");
    expect(JSON.stringify(readSettingsJson(file))).not.toContain("SECRET_STRING");
    expect(() => writeSettingsFileDurably(file, "{}\n")).toThrow();
    writeFileSync(file, '{"repaired":true}\n'); chmodSync(file, 0o644);
    expect(readSettingsJson(file)).toEqual({ kind: "parsed", value: { repaired: true } });
    writeSettingsFileDurably(file, '{"saved":true}\n');
    expect(readSettingsJson(file)).toEqual({ kind: "parsed", value: { saved: true } });
  });

  it("bounds regular-file reads and refuses other-account writable config", () => {
    const file = join(scratch(), "config.json"); writeFileSync(file, " ".repeat(4 * 1024 * 1024 + 1), { mode: 0o644 });
    expect(readSettingsJson(file).kind).toBe("unreadable");
    writeFileSync(file, "{}"); chmodSync(file, 0o666);
    expect(readSettingsJson(file).kind).toBe("unreadable");
  });
});
