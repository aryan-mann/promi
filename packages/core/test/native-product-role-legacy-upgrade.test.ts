import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { PROMI_DATABASE_VERSION, SessionStore } from "../src/core/chats/session-store.js";
import { stripNativeProductRoleSchemaForLegacyFixture } from "./strip-native-product-role-schema-for-legacy-fixture.js";

// Real SQLite role-owner regression, not a substitute for native caller admission tests.
it("reinstalls role tombstones and all triggers after a historical upgrade, retaining cross-connection ABA revocation", () => {
  const root = mkdtempSync(join(tmpdir(), "promi-role-legacy-upgrade-"));
  const file = join(root, "promi.sqlite");
  const close: Array<() => void> = [];
  const openStore = () => { const store = SessionStore.load(file); close.push(() => store.close()); return store; };
  const openSql = () => { const db = new DatabaseSync(file); close.push(() => db.close()); return db; };
  try {
    const initial = SessionStore.load(file);
    const projectId = "00000000-0000-4000-8000-000000000001";
    try {
      for (const id of ["coordinator", "worker", "other"]) {
        initial.upsert({ id, kind: "chat", sessionFile: "", title: id, createdAt: 1, updatedAt: 1 });
      }
      initial.createProject({ id: projectId, name: "Work", directory: root, coordinatorChatId: "coordinator",
        createdAt: 1, updatedAt: 1, archived: false });
      initial.createThread({ projectId, chatId: "worker", name: "review", goal: "Review work", createdAt: 2 });
    } finally { initial.close(); }
    const legacy = new DatabaseSync(file);
    try {
      // Unrelated objects must survive this narrowly scoped fixture teardown.
      legacy.exec(`CREATE TABLE fixture_audit (value TEXT);
        CREATE TRIGGER fixture_audit_title AFTER UPDATE OF title ON chats
        BEGIN INSERT INTO fixture_audit VALUES (NEW.title); END;`);
      stripNativeProductRoleSchemaForLegacyFixture(legacy);
      expect(legacy.prepare("SELECT name FROM sqlite_master WHERE name GLOB 'product_role_*'").all()).toEqual([]);
      legacy.exec("ALTER TABLE projects DROP COLUMN archived; PRAGMA user_version = 17;");
      expect(legacy.prepare("SELECT name FROM sqlite_master WHERE name = 'fixture_audit_title'").get())
        .toEqual({ name: "fixture_audit_title" });
    } finally { legacy.close(); }

    const a = openStore(), b = openStore(), sql = openSql();
    expect(sql.prepare("PRAGMA user_version").get()).toEqual({ user_version: PROMI_DATABASE_VERSION });
    expect(a.get("worker")?.title).toBe("worker");
    expect(a.projectForChat("worker")?.thread?.name).toBe("review");
    expect(a.projectForChat("worker")?.project.archived).toBe(false);
    const triggers = sql.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name GLOB 'product_role_*' ORDER BY name")
      .all().map(row => row.name);
    expect(triggers).toEqual([
      "product_role_chat_trust_delete", "product_role_chat_trust_insert", "product_role_chat_trust_update",
      "product_role_chats_delete", "product_role_chats_insert", "product_role_chats_update",
      "product_role_nesting_delete", "product_role_nesting_insert", "product_role_nesting_update",
      "product_role_projects_delete", "product_role_projects_insert", "product_role_projects_update",
      "product_role_threads_delete", "product_role_threads_insert", "product_role_threads_update",
    ]);

    // Fresh installation is idempotent, not an authority reset on every open.
    const baseline = a.productRoleEpoch("worker");
    openStore();
    expect(a.productRoleEpoch("worker")).toBe(baseline);
    b.patch("worker", { title: "Renamed" });
    expect(a.productRoleEpoch("worker")).toBe(baseline);
    expect(sql.prepare("SELECT value FROM fixture_audit").all()).toEqual([{ value: "Renamed" }]);

    // Same final role is not the same authority: a proof captured BEFORE the
    // transitions must become stale, even when another connection restores A.
    b.patch("worker", { temporary: true }); b.patch("worker", { temporary: false });
    expect(a.get("worker")?.temporary).toBe(false);
    expect(a.productRoleEpoch("worker")).not.toBe(baseline);
    const worker = a.productRoleEpoch("worker"), coordinator = a.productRoleEpoch("coordinator"), other = a.productRoleEpoch("other");
    b.setProjectArchived(projectId, true); b.setProjectArchived(projectId, false);
    expect(a.projectForChat("worker")?.project.archived).toBe(false);
    expect(a.productRoleEpoch("worker")).not.toBe(worker);
    expect(a.productRoleEpoch("coordinator")).not.toBe(coordinator);
    expect(a.productRoleEpoch("other")).toBe(other);

    const trust = a.productRoleEpoch("other");
    sql.prepare("INSERT INTO chat_trusted_directories (chat_id, position, path, access) VALUES ('other', 0, ?, 'read')").run(root);
    const inserted = a.productRoleEpoch("other");
    expect(inserted).not.toBe(trust);
    sql.exec("UPDATE chat_trusted_directories SET access = 'read-write' WHERE chat_id = 'other'; UPDATE chat_trusted_directories SET access = 'read' WHERE chat_id = 'other';");
    expect(a.productRoleEpoch("other")).not.toBe(inserted);
    sql.exec("DELETE FROM chat_trusted_directories WHERE chat_id = 'other';");
    expect(a.productRoleEpoch("other")).not.toBe(trust);
    expect(sql.prepare("SELECT * FROM chat_trusted_directories WHERE chat_id = 'other'").all()).toEqual([]);

    const row = a.get("other")!, tombstone = a.productRoleEpoch("other");
    b.remove("other"); b.upsert(row);
    expect(a.get("other")?.createdAt).toBe(row.createdAt);
    expect(a.productRoleEpoch("other")).not.toBe(tombstone);
    const durable = a.productRoleEpoch("other");
    expect(openStore().productRoleEpoch("other")).toBe(durable);
  } finally {
    for (const fn of close.reverse()) fn();
    rmSync(root, { recursive: true, force: true });
  }
});
