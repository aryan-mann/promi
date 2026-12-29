import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";

import type { AssistantMessage } from "@earendil-works/pi-ai";
import { LegacySessionWriter as SessionManager } from "./fixtures/legacy-session-writer.js";
import { describe, expect, it } from "vitest";

import { applyCompletionPage } from "../src/core/chats/completion-reconciliation.js";
import { PROMI_DATABASE_VERSION, SessionStore } from "../src/core/chats/session-store.js";
import { stripNativeProductRoleSchemaForLegacyFixture } from "./strip-native-product-role-schema-for-legacy-fixture.js";

const WORK_TAG_ID = "00000000-0000-4000-8000-000000000001";
const PLANNING_TAG_ID = "00000000-0000-4000-8000-000000000002";

function testAssistantMessage(timestamp: number): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text: "Here is the plan." }],
    api: "openai-responses",
    provider: "example-provider",
    model: "test",
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp,
  };
}

describe("SessionStore", () => {
  it("keeps a verified private copy of the old database before upgrading it", () => {
    const root = mkdtempSync(join(tmpdir(), "prom-migration-backup-"));
    const databaseFile = join(root, "promi.sqlite");
    const backupDirectory = join(root, "backups", "database");
    const initial = SessionStore.load(databaseFile, undefined, { backupDirectory });
    initial.upsert({ id: "old", sessionFile: "", title: "Old", kind: "chat", createdAt: 1, updatedAt: 1 });
    initial.close();
    // A fresh profile and an up-to-date one need no copy.
    expect(existsSync(backupDirectory)).toBe(false);
    const old = new DatabaseSync(databaseFile);
    stripNativeProductRoleSchemaForLegacyFixture(old);
    old.exec("ALTER TABLE projects DROP COLUMN snoozed_till; PRAGMA user_version = 23;");
    old.close();

    const store = SessionStore.load(databaseFile, undefined, { backupDirectory });
    expect(store.get("old")?.title).toBe("Old");
    store.close();
    const backups = readdirSync(backupDirectory);
    expect(backups).toEqual([expect.stringMatching(new RegExp(`^promi-v23-before-v${PROMI_DATABASE_VERSION}-[0-9TZ]+-[0-9a-f-]{36}\\.sqlite$`))]);
    expect(statSync(backupDirectory).mode & 0o777).toBe(0o700);
    expect(statSync(join(backupDirectory, backups[0]!)).mode & 0o777).toBe(0o600);
    const copy = new DatabaseSync(join(backupDirectory, backups[0]!), { readOnly: true });
    expect(copy.prepare("PRAGMA user_version").get()).toEqual({ user_version: 23 });
    expect(copy.prepare("SELECT title FROM chats WHERE id = 'old'").get()).toEqual({ title: "Old" });
    copy.close();
    SessionStore.load(databaseFile, undefined, { backupDirectory }).close();
    expect(readdirSync(backupDirectory)).toHaveLength(1);
  });

  it("leaves the old database and its copy intact when an upgrade fails part way", () => {
    const root = mkdtempSync(join(tmpdir(), "prom-migration-failure-"));
    const databaseFile = join(root, "promi.sqlite");
    const backupDirectory = join(root, "backups", "database");
    const initial = SessionStore.load(databaseFile);
    initial.upsert({ id: "kept", sessionFile: "", title: "Kept", kind: "chat", createdAt: 1, updatedAt: 1 });
    initial.close();
    // Claim version 9 while the v10 column exists, so the upgrade's ALTER TABLE fails mid-transaction.
    const old = new DatabaseSync(databaseFile);
    stripNativeProductRoleSchemaForLegacyFixture(old);
    old.exec("PRAGMA user_version = 9;");
    old.close();

    expect(() => SessionStore.load(databaseFile, undefined, { backupDirectory })).toThrow(/duplicate column/);
    const after = new DatabaseSync(databaseFile, { readOnly: true });
    expect(after.prepare("PRAGMA user_version").get()).toEqual({ user_version: 9 });
    expect(after.prepare("SELECT title FROM chats WHERE id = 'kept'").get()).toEqual({ title: "Kept" });
    after.close();
    expect(readdirSync(backupDirectory)).toEqual([expect.stringMatching(new RegExp(`^promi-v9-before-v${PROMI_DATABASE_VERSION}-`))]);
  });

  it("migrates v16 databases additively and preserves chat cwd across writes", () => {
    const root = mkdtempSync(join(tmpdir(), "prom-project-migration-"));
    const databaseFile = join(root, "promi.sqlite");
    const initial = SessionStore.load(databaseFile);
    initial.upsert({ id: "old", sessionFile: "", title: "Old", kind: "chat", createdAt: 1, updatedAt: 1 });
    initial.close();
    const old = new DatabaseSync(databaseFile);
    stripNativeProductRoleSchemaForLegacyFixture(old);
    old.exec(`DROP TABLE project_threads; DROP TABLE projects; ALTER TABLE chats DROP COLUMN cwd; PRAGMA user_version = 16;`);
    old.close();

    const store = SessionStore.load(databaseFile);
    expect(store.get("old")?.cwd).toBeUndefined();
    expect(store.projects()).toEqual([]);
    expect(store.threads()).toEqual([]);
    store.patch("old", { cwd: "/tmp/old" });
    store.upsert({ ...store.get("old")!, title: "Updated" });
    store.close();
    const reloaded = SessionStore.load(databaseFile);
    expect(reloaded.get("old")?.cwd).toBe("/tmp/old");
    reloaded.patch("old", { cwd: undefined });
    expect(reloaded.get("old")?.cwd).toBeUndefined();
    reloaded.close();
  });

  it("migrates v17 projects to reversible archive state without changing membership", () => {
    const root = mkdtempSync(join(tmpdir(), "prom-project-archive-migration-"));
    const databaseFile = join(root, "promi.sqlite");
    const id = "00000000-0000-4000-8000-000000000005";
    const initial = SessionStore.load(databaseFile);
    for (const chatId of ["coordinator", "worker"]) {
      initial.upsert({ id: chatId, sessionFile: "", title: chatId, kind: "chat", createdAt: 1, updatedAt: 1 });
    }
    initial.createProject({ id, name: "Work", directory: "/tmp/work", coordinatorChatId: "coordinator",
      createdAt: 1, updatedAt: 1, archived: false });
    initial.createThread({ projectId: id, chatId: "worker", name: "review", goal: "Review work", createdAt: 2 });
    initial.close();
    const old = new DatabaseSync(databaseFile);
    stripNativeProductRoleSchemaForLegacyFixture(old);
    old.exec("ALTER TABLE projects DROP COLUMN archived; PRAGMA user_version = 17;");
    old.close();
    const migrated = SessionStore.load(databaseFile);
    expect(migrated.projects()[0]?.archived).toBe(false);
    expect(migrated.projectForChat("worker")?.thread?.name).toBe("review");
    expect(migrated.setProjectArchived(id, true)?.archived).toBe(true);
    migrated.close();
    const restored = SessionStore.load(databaseFile);
    expect(restored.projects()[0]?.archived).toBe(true);
    restored.close();
  });

  it("migrates v18 thread associations with safe defaults for reversible moves", () => {
    const databaseFile = join(mkdtempSync(join(tmpdir(), "prom-project-move-migration-")), "promi.sqlite");
    const initial = SessionStore.load(databaseFile);
    initial.close();
    const old = new DatabaseSync(databaseFile);
    stripNativeProductRoleSchemaForLegacyFixture(old);
    old.exec("ALTER TABLE project_threads DROP COLUMN previous_cwd; ALTER TABLE project_threads DROP COLUMN added_grant; PRAGMA user_version = 18;");
    old.close();
    const migrated = SessionStore.load(databaseFile);
    migrated.close();
    const check = new DatabaseSync(databaseFile);
    expect(check.prepare("PRAGMA user_version").get()).toEqual({ user_version: PROMI_DATABASE_VERSION });
    expect((check.prepare("PRAGMA table_info(project_threads)").all() as Array<{ name: string }>).map((row) => row.name))
      .toEqual(expect.arrayContaining(["previous_cwd", "added_grant"]));
    check.close();
  });

  it("migrates v23 projects and persists project-only snooze without changing children or ordering", () => {
    const databaseFile = join(mkdtempSync(join(tmpdir(), "prom-project-snooze-")), "promi.sqlite");
    const project = { id: "00000000-0000-4000-8000-000000000025", name: "Work", directory: "/tmp/work",
      coordinatorChatId: "coordinator", createdAt: 1, updatedAt: 1, position: 3, archived: false };
    let store = SessionStore.load(databaseFile);
    for (const id of ["coordinator", "worker", "independent"]) {
      store.upsert({ id, sessionFile: "", title: id, kind: "chat", createdAt: 1, updatedAt: 1,
        pinned: true, ...(id === "independent" ? { snoozedTill: 456_789 } : {}) });
    }
    store.createProject(project);
    store.createThread({ projectId: project.id, chatId: "worker", name: "build", goal: "Build", createdAt: 2 });
    store.createThread({ projectId: project.id, chatId: "independent", name: "review", goal: "Review", createdAt: 3 });
    const beforeChats = store.list();
    const beforeThreads = store.threads();
    store.close();
    const old = new DatabaseSync(databaseFile);
    stripNativeProductRoleSchemaForLegacyFixture(old);
    old.exec("ALTER TABLE projects DROP COLUMN snoozed_till; PRAGMA user_version = 23;");
    old.close();

    store = SessionStore.load(databaseFile);
    expect(store.projects()).toEqual([project]);
    expect(store.setProjectSnoozedTill(project.id, 123_456)).toMatchObject({ ...project, updatedAt: expect.any(Number), snoozedTill: 123_456 });
    expect(store.projectForChat("coordinator")?.project.snoozedTill).toBe(123_456);
    expect(store.projectForChat("worker")?.project.snoozedTill).toBe(123_456);
    expect(store.list()).toEqual(beforeChats);
    expect(store.threads()).toEqual(beforeThreads);
    store.renameProject(project.id, "Renamed");
    store.setProjectArchived(project.id, true);
    store.close();
    store = SessionStore.load(databaseFile);
    expect(store.projects()[0]).toMatchObject({ snoozedTill: 123_456, position: 3, archived: true, name: "Renamed" });
    expect(() => store.setProjectSnoozedTill(project.id, Number.NaN)).toThrow();
    expect(() => store.setProjectSnoozedTill(project.id, 12.5)).toThrow();
    expect(store.projects()[0]?.snoozedTill).toBe(123_456);
    expect(store.setProjectSnoozedTill("missing", null)).toBeUndefined();
    expect(store.setProjectSnoozedTill(project.id, null)).not.toHaveProperty("snoozedTill");
    expect(store.list()).toEqual(beforeChats);
    expect(store.threads()).toEqual(beforeThreads);
    store.close();
    store = SessionStore.load(databaseFile);
    expect(store.projects()[0]).not.toHaveProperty("snoozedTill");
    store.close();
  });

  it("migrates v24 chats additively and persists a per-chat display mode", () => {
    const databaseFile = join(mkdtempSync(join(tmpdir(), "prom-display-mode-")), "promi.sqlite");
    let store = SessionStore.load(databaseFile);
    store.upsert({ id: "chat", sessionFile: "", title: "Chat", kind: "chat", createdAt: 1, updatedAt: 1 });
    const before = store.list();
    store.close();
    const old = new DatabaseSync(databaseFile);
    stripNativeProductRoleSchemaForLegacyFixture(old);
    old.exec("ALTER TABLE chats DROP COLUMN display_mode; PRAGMA user_version = 24;");
    old.close();

    store = SessionStore.load(databaseFile);
    expect(store.list()).toEqual(before);
    expect(store.patch("chat", { displayMode: "simple" })?.displayMode).toBe("simple");
    store.close();
    store = SessionStore.load(databaseFile);
    expect(store.get("chat")?.displayMode).toBe("simple");
    expect(store.list()[0]).toMatchObject({ id: "chat", displayMode: "simple" });
    expect(store.patch("chat", { displayMode: "default" })?.displayMode).toBe("default");
    store.upsert({ id: "plain", sessionFile: "", title: "Plain", kind: "chat", createdAt: 2, updatedAt: 2 });
    expect(store.clearDisplayModes()).toBe(1);
    expect(store.get("chat")?.displayMode).toBeUndefined();
    expect(store.clearDisplayModes()).toBe(0);
    store.close();
    store = SessionStore.load(databaseFile);
    expect(store.get("chat")?.displayMode).toBeUndefined();
    store.close();
    const check = new DatabaseSync(databaseFile);
    expect(() => check.exec("UPDATE chats SET display_mode = 'bubbles'")).toThrow();
    check.close();
  });

  it("migrates optional project positions and persists Move up order", () => {
    const databaseFile = join(mkdtempSync(join(tmpdir(), "prom-project-order-")), "promi.sqlite");
    let store = SessionStore.load(databaseFile);
    const projects = [
      { id: "00000000-0000-4000-8000-000000000021", name: "Zulu", coordinatorChatId: "zulu" },
      { id: "00000000-0000-4000-8000-000000000022", name: "Alpha", coordinatorChatId: "alpha" },
      { id: "00000000-0000-4000-8000-000000000023", name: "Middle", coordinatorChatId: "middle" },
    ] as const;
    for (const project of projects) {
      store.upsert({ id: project.coordinatorChatId, sessionFile: "", title: project.name,
        kind: "chat", createdAt: 1, updatedAt: 1 });
      store.createProject({ ...project, directory: `/tmp/${project.coordinatorChatId}`,
        createdAt: 1, updatedAt: 1, archived: false });
    }
    store.close();

    const old = new DatabaseSync(databaseFile);
    stripNativeProductRoleSchemaForLegacyFixture(old);
    old.exec("ALTER TABLE projects DROP COLUMN position; PRAGMA user_version = 22;");
    old.close();

    store = SessionStore.load(databaseFile);
    expect(store.projects().map((project) => project.name)).toEqual(["Alpha", "Middle", "Zulu"]);
    expect(store.projects().every((project) => project.position === undefined)).toBe(true);
    expect(store.moveProjectUp(projects[2].id)?.name).toBe("Middle");
    expect(store.projects().map((project) => project.name)).toEqual(["Middle", "Alpha", "Zulu"]);
    store.close();

    store = SessionStore.load(databaseFile);
    expect(store.projects().map((project) => [project.name, project.position])).toEqual([
      ["Middle", 0], ["Alpha", 1], ["Zulu", 2],
    ]);
    store.close();
  });

  it("migrates and preserves pin state through other metadata updates", () => {
    const databaseFile = join(mkdtempSync(join(tmpdir(), "prom-pin-migration-")), "promi.sqlite");
    const initial = SessionStore.load(databaseFile);
    initial.upsert({
      id: "chat",
      sessionFile: "",
      title: "Chat",
      kind: "chat",
      createdAt: 1,
      updatedAt: 1,
    });
    initial.close();

    const old = new DatabaseSync(databaseFile);
    stripNativeProductRoleSchemaForLegacyFixture(old);
    old.exec("ALTER TABLE chats DROP COLUMN pinned; PRAGMA user_version = 21;");
    old.close();

    let store = SessionStore.load(databaseFile);
    expect(store.get("chat")?.pinned).toBe(false);
    store.patch("chat", { pinned: true });
    store.appendInfo("chat", { title: "Renamed", description: "Kept" }, 2);
    store.patch("chat", { archived: true, updatedAt: 3 });
    store.close();

    store = SessionStore.load(databaseFile);
    expect(store.productMetadataFor("chat")).toMatchObject({
      title: "Renamed",
      archived: true,
      pinned: true,
      updatedAt: 3,
    });
    store.patch("chat", { pinned: false });
    expect(store.productMetadataFor("chat")).not.toHaveProperty("pinned");
    store.close();
  });

  it("migrates and preserves snooze timestamps through other metadata updates", () => {
    const databaseFile = join(mkdtempSync(join(tmpdir(), "prom-snooze-migration-")), "promi.sqlite");
    const initial = SessionStore.load(databaseFile);
    initial.upsert({
      id: "chat",
      sessionFile: "",
      title: "Chat",
      kind: "chat",
      createdAt: 1,
      updatedAt: 1,
    });
    initial.close();

    const old = new DatabaseSync(databaseFile);
    stripNativeProductRoleSchemaForLegacyFixture(old);
    old.exec("ALTER TABLE chats DROP COLUMN snoozed_till; PRAGMA user_version = 19;");
    old.close();

    let store = SessionStore.load(databaseFile);
    expect(store.get("chat")?.snoozedTill).toBeUndefined();
    store.patch("chat", { snoozedTill: 123_456 });
    store.appendInfo("chat", { title: "Renamed", description: "Kept" }, 2);
    store.patch("chat", { archived: true, updatedAt: 3 });
    store.close();

    store = SessionStore.load(databaseFile);
    expect(store.productMetadataFor("chat")).toMatchObject({
      title: "Renamed",
      archived: true,
      snoozedTill: 123_456,
      updatedAt: 3,
    });
    store.patch("chat", { snoozedTill: undefined });
    expect(store.productMetadataFor("chat")).not.toHaveProperty("snoozedTill");
    store.close();
  });

  it("repairs a current-version database missing the notification-review table", () => {
    const databaseFile = join(mkdtempSync(join(tmpdir(), "prom-notification-repair-")), "promi.sqlite");
    SessionStore.load(databaseFile).close();
    const broken = new DatabaseSync(databaseFile);
    broken.exec("DROP TABLE notification_review_events;");
    broken.close();

    SessionStore.load(databaseFile).close();
    const repaired = new DatabaseSync(databaseFile, { readOnly: true });
    expect(repaired.prepare("SELECT id FROM notification_review_events").all()).toEqual([]);
    repaired.close();
  });

  it("preserves historical notification claims without adopting or replaying them", () => {
    const databaseFile = join(mkdtempSync(join(tmpdir(), "prom-notification-history-")), "promi.sqlite");
    const store = SessionStore.load(databaseFile);
    for (const id of ["source", "destination"]) {
      store.upsert({ id, sessionFile: "", title: id, kind: "chat", createdAt: 1, updatedAt: 1 });
    }
    store.close();
    const legacy = new DatabaseSync(databaseFile);
    const statuses = ["pending", "running", "staged"];
    for (const status of statuses) {
      legacy.prepare(`INSERT INTO notification_review_events
        (id, destination_chat_id, source_chat_id, urgent, wake_eligible, wake_depth, created_at, status)
        VALUES (?, 'destination', 'source', 0, 1, 1, 100, ?)`).run(status, status);
    }
    legacy.close();
    SessionStore.load(databaseFile).close();
    const reopened = new DatabaseSync(databaseFile, { readOnly: true });
    expect(reopened.prepare("SELECT id, status FROM notification_review_events ORDER BY id").all())
      .toEqual(statuses.map(status => ({ id: status, status })));
    reopened.close();
  });

  it("moves existing chats between projects and restores their cwd and grants on removal", () => {
    const store = SessionStore.load(join(mkdtempSync(join(tmpdir(), "prom-project-move-")), "promi.sqlite"));
    const first = "00000000-0000-4000-8000-000000000010";
    const second = "00000000-0000-4000-8000-000000000011";
    for (const id of ["a", "b", "member"]) {
      store.upsert({ id, sessionFile: "", title: id, kind: "chat", createdAt: 1, updatedAt: 1,
        ...(id === "member" ? { cwd: "/tmp/original", trustedDirectories: [{ path: "/tmp/other", access: "read" as const }] } : {}) });
    }
    for (const [id, coordinatorChatId] of [[first, "a"], [second, "b"]] as const) {
      store.createProject({ id, coordinatorChatId, name: id, directory: `/tmp/${id}`,
        archived: false, createdAt: 1, updatedAt: 1 });
    }
    const p1 = "/tmp/first-thread";
    const p2 = "/tmp/second-thread";
    expect(() => store.moveThread("a", { projectId: first, name: "x", goal: "X", directory: p1 }))
      .toThrow(/coordinator/);
    expect(() => store.moveThread("member", { projectId: "missing", name: "x", goal: "X", directory: p1 }))
      .toThrow(/Active project/);
    expect(store.get("member")?.cwd).toBe("/tmp/original");
    store.moveThread("member", { projectId: first, name: "member", goal: "Keep working", directory: p1 });
    expect(store.projectForChat("member")?.project.id).toBe(first);
    expect(store.get("member")?.trustedDirectories).toEqual(expect.arrayContaining([
      { path: "/tmp/other", access: "read" }, { path: p1, access: "read-write" },
    ]));
    store.moveThread("member", { projectId: second, name: "member", goal: "Keep working", directory: p2 });
    expect(store.get("member")?.trustedDirectories.map((grant) => grant.path)).not.toContain(p1);
    expect(store.projectForChat("member")?.project.id).toBe(second);
    store.moveThread("member", null);
    expect(store.get("member")?.cwd).toBe("/tmp/original");
    expect(store.get("member")?.trustedDirectories).toEqual([{ path: "/tmp/other", access: "read" }]);
    expect(store.projectForChat("member")).toBeUndefined();
    store.close();
  });

  it("imports cwd from legacy session metadata", () => {
    const root = mkdtempSync(join(tmpdir(), "prom-project-legacy-"));
    const databaseFile = join(root, "promi.sqlite");
    const legacy = join(root, "chats.json");
    writeFileSync(legacy, JSON.stringify({ version: 4, tags: [], sessions: [{
      id: "old", sessionFile: "", cwd: "/tmp/legacy", title: "Old",
      kind: "chat", createdAt: 1, updatedAt: 1,
    }] }));
    const store = SessionStore.load(databaseFile, legacy);
    expect(store.get("old")?.cwd).toBe("/tmp/legacy");
    store.close();
  });

  it("persists projects and threads, enforces unique names, and cascades chat deletion", () => {
    const root = mkdtempSync(join(tmpdir(), "prom-project-store-"));
    const databaseFile = join(root, "promi.sqlite");
    const first = SessionStore.load(databaseFile);
    const second = SessionStore.load(databaseFile);
    for (const id of ["coordinator", "thread", "other-thread", "other-coordinator"]) {
      first.upsert({ id, sessionFile: "", title: id, kind: "chat", createdAt: 1, updatedAt: 1 });
    }
    const project = { id: "00000000-0000-4000-8000-000000000003", name: "Plan",
      directory: "/tmp/plan", coordinatorChatId: "coordinator", createdAt: 1, updatedAt: 2, archived: false };
    const thread = { projectId: project.id, chatId: "thread", name: "build-api", goal: "Build API", createdAt: 3 };
    first.createProject(project);
    first.createThread(thread);
    expect(second.projects()).toEqual([project]);
    expect(second.threads()).toEqual([thread]);
    expect(second.projectForChat("coordinator")).toEqual({ project, role: "coordinator" });
    expect(second.projectForChat("thread")).toEqual({ project, role: "thread", thread });
    expect(() => first.createThread({ ...thread, chatId: "other-thread" })).toThrow();
    expect(first.threads()).toEqual([thread]);
    first.remove("thread");
    expect(second.projectForChat("thread")).toBeUndefined();
    expect(second.projects()).toEqual([project]);
    first.createThread({ ...thread, chatId: "other-thread" });
    expect(second.setProjectArchived(project.id, true)).toMatchObject({ id: project.id, archived: true });
    expect(first.projectForChat("other-thread")?.project.archived).toBe(true);
    expect(first.threads()).toContainEqual({ ...thread, chatId: "other-thread" });
    expect(first.get("other-thread")).toBeDefined();
    expect(second.setProjectArchived(project.id, false)?.archived).toBe(false);
    expect(second.setProjectArchived("missing", true)).toBeUndefined();
    first.createProject({ ...project, id: "00000000-0000-4000-8000-000000000004", coordinatorChatId: "other-coordinator" });
    first.remove("other-coordinator");
    expect(second.projects()).toEqual([expect.objectContaining({ id: project.id, archived: false })]);
    first.close();
    second.close();
  });
  it("migrates parent links and clears them on parent deletion without deleting children", () => {
    const root = mkdtempSync(join(tmpdir(), "prom-parent-store-"));
    const databaseFile = join(root, "promi.sqlite");
    let store = SessionStore.load(databaseFile);
    store.upsert({ id: "parent", sessionFile: "", title: "Parent", kind: "chat", createdAt: 1, updatedAt: 1 });
    store.close();
    const old = new DatabaseSync(databaseFile);
    stripNativeProductRoleSchemaForLegacyFixture(old);
    old.exec(`
      DROP TABLE automation_chat_origins;
      ALTER TABLE automations DROP COLUMN revision;
      ALTER TABLE automations DROP COLUMN model_provider;
      ALTER TABLE automations DROP COLUMN model_id;
      ALTER TABLE automations DROP COLUMN thinking_level;
      ALTER TABLE chats DROP COLUMN parent_chat_id;
      ALTER TABLE chats DROP COLUMN last_notification_at;
      PRAGMA user_version = 9;
    `);
    old.close();
    store = SessionStore.load(databaseFile);
    expect(store.get("parent")?.parentChatId).toBeUndefined();
    store.upsert({ id: "child", parentChatId: "parent", sessionFile: "", title: "Child", kind: "chat", createdAt: 2, updatedAt: 2 });
    store.close();
    store = SessionStore.load(databaseFile);
    expect(store.productMetadataFor("child")?.parentChatId).toBe("parent");
    store.remove("parent");
    expect(store.productMetadataFor("child")?.parentChatId).toBeUndefined();
    expect(store.get("child")?.title).toBe("Child");
    store.close();
  });

  it("reserves durable sequential fork numbers per parent", () => {
    const root = mkdtempSync(join(tmpdir(), "prom-fork-store-"));
    const databaseFile = join(root, "promi.sqlite");
    let store = SessionStore.load(databaseFile);
    store.upsert({ id: "parent", sessionFile: "", title: "Parent", kind: "chat", createdAt: 1, updatedAt: 1 });
    store.upsert({ id: "other", sessionFile: "", title: "Other", kind: "chat", createdAt: 1, updatedAt: 1 });
    expect(store.reserveForkNumber("parent")).toBe(1);
    expect(store.reserveForkNumber("parent")).toBe(2);
    expect(store.reserveForkNumber("other")).toBe(1);
    store.close();

    store = SessionStore.load(databaseFile);
    expect(store.reserveForkNumber("parent")).toBe(3);
    store.remove("parent");
    expect(() => store.reserveForkNumber("parent")).toThrow();
    store.close();
  });

  it("persists chat emoji ownership, including a user removal, and migrates older databases", () => {
    const root = mkdtempSync(join(tmpdir(), "prom-emoji-store-"));
    const databaseFile = join(root, "promi.sqlite");
    let store = SessionStore.load(databaseFile);
    store.upsert({
      id: "chat",
      sessionFile: "",
      title: "Chat",
      kind: "chat",
      createdAt: 1,
      updatedAt: 1,
      emoji: { value: "\u{1F680}", setBy: "model" },
    });
    store.upsert({ id: "plain", sessionFile: "", title: "Plain", kind: "chat", createdAt: 1, updatedAt: 1 });
    expect(store.productMetadataFor("chat")?.emoji).toEqual({ value: "\u{1F680}", setBy: "model" });
    store.patch("chat", { emoji: { value: null, setBy: "user" } });
    expect(() => store.patch("plain", { emoji: { value: "ab", setBy: "user" } })).toThrow();
    store.close();

    store = SessionStore.load(databaseFile);
    expect(store.get("chat")?.emoji).toEqual({ value: null, setBy: "user" });
    expect(store.productMetadataFor("plain")).not.toHaveProperty("emoji");
    store.close();

    const old = new DatabaseSync(databaseFile);
    stripNativeProductRoleSchemaForLegacyFixture(old);
    old.exec(`
      ALTER TABLE chats DROP COLUMN emoji;
      ALTER TABLE chats DROP COLUMN emoji_set_by;
      PRAGMA user_version = 14;
    `);
    old.close();
    store = SessionStore.load(databaseFile);
    expect(store.get("chat")).not.toHaveProperty("emoji");
    store.patch("chat", { emoji: { value: "A", setBy: "user" } });
    expect(store.get("chat")?.emoji).toEqual({ value: "A", setBy: "user" });
    store.close();
  });

  it("persists ordered chat resources, drops invalid external rows, and migrates v28 databases", () => {
    const root = mkdtempSync(join(tmpdir(), "prom-resources-store-"));
    const databaseFile = join(root, "promi.sqlite");
    const backupDirectory = join(root, "backups", "database");
    const pr = { title: "PR #12", description: "Retry uploads", uri: "https://github.com/acme/app/pull/12" };
    const report = { title: "Report", description: "Weekly summary", uri: "/home/me/.agents/artifacts/report.md" };
    let store = SessionStore.load(databaseFile);
    store.upsert({ id: "chat", sessionFile: "", title: "Chat", kind: "chat", createdAt: 1, updatedAt: 1 });
    store.upsert({ id: "other", sessionFile: "", title: "Other", kind: "chat", createdAt: 1, updatedAt: 1 });
    expect(store.productMetadataFor("chat")).not.toHaveProperty("resources");
    store.patch("chat", { resources: [report, pr] });
    expect(() => store.patch("other", { resources: [pr, pr] })).toThrow(/Duplicate resource URI/);
    expect(() => store.patch("other", { resources: [{ ...pr, uri: "javascript:alert(1)" }] })).toThrow();
    expect(store.get("other")?.resources).toEqual([]);
    store.close();

    store = SessionStore.load(databaseFile);
    expect(store.productMetadataFor("chat")?.resources).toEqual([report, pr]);
    store.patch("chat", { title: "Renamed" });
    expect(store.get("chat")?.resources).toEqual([report, pr]);
    store.close();

    // A row written outside Promi that no longer validates is skipped; the chat itself stays listed.
    const external = new DatabaseSync(databaseFile);
    external.prepare("INSERT INTO chat_resources (chat_id, position, title, description, uri) VALUES (?, ?, ?, ?, ?)")
      .run("chat", 2, "Bad", "Not openable", "javascript:alert(1)");
    external.close();
    store = SessionStore.load(databaseFile);
    expect(store.productMetadataFor("chat")?.resources).toEqual([report, pr]);
    store.patch("chat", { resources: [] });
    expect(store.productMetadataFor("chat")).not.toHaveProperty("resources");
    store.patch("chat", { resources: [pr] });
    store.remove("chat");
    store.close();
    const cascaded = new DatabaseSync(databaseFile, { readOnly: true });
    expect(cascaded.prepare("SELECT COUNT(*) AS count FROM chat_resources").get()).toEqual({ count: 0 });
    cascaded.close();

    const old = new DatabaseSync(databaseFile);
    stripNativeProductRoleSchemaForLegacyFixture(old);
    old.exec("DROP TABLE chat_resources; PRAGMA user_version = 28;");
    old.close();
    store = SessionStore.load(databaseFile, undefined, { backupDirectory });
    store.patch("other", { resources: [pr] });
    expect(store.productMetadataFor("other")?.resources).toEqual([pr]);
    store.close();
    expect(readdirSync(backupDirectory)).toEqual([expect.stringMatching(new RegExp(`^promi-v28-before-v${PROMI_DATABASE_VERSION}-`))]);
  });

  it("creates chat metadata tables in the general Promi database", () => {
    const root = mkdtempSync(join(tmpdir(), "prom-store-"));
    const databaseFile = join(root, "promi.sqlite");
    SessionStore.load(databaseFile);

    const database = new DatabaseSync(databaseFile, { readOnly: true });
    try {
      const rows = database.prepare(`
        SELECT name FROM sqlite_master
        WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
        ORDER BY name
      `).all() as unknown as Array<{ name: string }>;
      expect(rows.map((row) => row.name)).toEqual([
        "app_metadata",
        "automation_chat_origins",
        "automation_runs",
        "automations",
        "chat_change_receipts",
        "chat_fork_counters",
        "chat_infos",
        "chat_resources",
        "chat_subthreads",
        "chat_surfaces",
        "chat_tags",
        "chat_trusted_directories",
        "chat_unread_replies",
        "chat_visibility",
        "chats",
        "deferred_wait_completions",
        "deferred_waits",
        "notification_review_events",
        "plugin_operation_diagnostics",
        "product_role_epochs",
        "project_threads",
        "projects",
        "queued_messages",
        "review_comments",
        "tags",
        "worker_archive_receipts",
      ]);
    } finally {
      database.close();
    }
  });

  it("imports the legacy JSON once and leaves it unchanged as a recovery source", () => {
    const root = mkdtempSync(join(tmpdir(), "prom-store-"));
    const databaseFile = join(root, "promi.sqlite");
    const legacyFile = join(root, "chats.json");
    const original = {
      version: 4,
      tags: [{ id: WORK_TAG_ID, name: "Work", color: "#60a5fa" }],
      sessions: [{
        id: "existing",
        sessionFile: "",
        title: "Existing chat",
        infos: [{
          title: "Existing chat",
          description: "Recovered description",
          createdAt: 1,
        }],
        kind: "chat",
        createdAt: 1,
        updatedAt: 1,
        tags: [WORK_TAG_ID],
        archived: true,
        trustedDirectories: [{ path: "/tmp/project", access: "read" }],
      }],
    };
    writeFileSync(legacyFile, JSON.stringify(original));

    const store = SessionStore.load(databaseFile, legacyFile);
    store.patch("existing", { title: "First update", updatedAt: 2 });
    store.patch("existing", { title: "Second update", updatedAt: 3 });

    expect(JSON.parse(readFileSync(legacyFile, "utf8"))).toEqual(original);
    const reloaded = SessionStore.load(databaseFile, legacyFile);
    expect(reloaded.get("existing")).toMatchObject({
      title: "Second update",
      infos: original.sessions[0]?.infos,
      tags: [WORK_TAG_ID],
      archived: true,
      trustedDirectories: [{ path: "/tmp/project", access: "read" }],
    });
    expect(reloaded.tagCatalog()).toEqual(original.tags);
  });

  it("persists temporary chats while excluding them from product discovery", () => {
    const root = mkdtempSync(join(tmpdir(), "prom-store-"));
    const databaseFile = join(root, "promi.sqlite");
    const store = SessionStore.load(databaseFile);
    store.upsert({
      id: "temporary-chat",
      sessionFile: "",
      title: "Temporary chat",
      kind: "chat",
      createdAt: 1,
      updatedAt: 1,
      lastMessageAt: 1,
      tags: [],
      archived: false,
      trustedDirectories: [],
    });
    store.patch("temporary-chat", { temporary: true });
    store.close();

    const reloaded = SessionStore.load(databaseFile);
    expect(reloaded.get("temporary-chat")?.temporary).toBe(true);
    expect(reloaded.metadata()).toEqual([
      expect.objectContaining({ id: "temporary-chat" }),
    ]);
    expect(reloaded.productMetadata()).toEqual([]);
  });

  it("persists whether the user manually chose a chat title", () => {
    const root = mkdtempSync(join(tmpdir(), "prom-store-"));
    const databaseFile = join(root, "promi.sqlite");
    const store = SessionStore.load(databaseFile);
    store.upsert({
      id: "chat-1",
      sessionFile: "",
      title: "Initial title",
      kind: "chat",
      createdAt: 1,
      updatedAt: 1,
      lastMessageAt: 1,
      tags: [],
      archived: false,
      trustedDirectories: [],
    });

    store.patch("chat-1", { userManagedTitle: true });
    store.appendInfo("chat-1", { title: "My title", description: "" }, 2);
    store.close();

    const reloaded = SessionStore.load(databaseFile);
    expect(reloaded.get("chat-1")?.userManagedTitle).toBe(true);
    reloaded.appendModelInfo(
      "chat-1",
      { title: "Model title", description: "Updated context" },
      3,
    );
    expect(reloaded.get("chat-1")).toMatchObject({
      title: "My title",
      infos: [
        expect.objectContaining({ title: "My title" }),
        expect.objectContaining({ title: "My title", description: "Updated context" }),
      ],
    });
  });

  it("migrates the desktop chat index into core-owned session metadata", () => {
    const root = mkdtempSync(join(tmpdir(), "prom-store-"));
    const sessionFile = join(root, "session.jsonl");
    const databaseFile = join(root, "promi.sqlite");
    const indexFile = join(root, "chats.json");
    writeFileSync(sessionFile, "{}\n");
    writeFileSync(
      indexFile,
      JSON.stringify({
        version: 1,
        chats: [
          {
            id: "profile",
            sessionFile,
            title: "Profile",
            mode: "onboarding",
            createdAt: 1,
            updatedAt: 2,
          },
        ],
      }),
    );

    const store = SessionStore.load(databaseFile, indexFile);
    expect(store.profile()).toMatchObject({ id: "profile", kind: "profile" });
    expect(store.metadata()).toEqual([
      {
        id: "profile",
        createdAt: 1,
        updatedAt: 2,
        sessionName: "Profile",
      },
    ]);
  });

  it("migrates existing tags to description-aware storage", () => {
    const root = mkdtempSync(join(tmpdir(), "prom-store-"));
    const databaseFile = join(root, "promi.sqlite");
    SessionStore.load(databaseFile).close();
    const legacy = new DatabaseSync(databaseFile);
    stripNativeProductRoleSchemaForLegacyFixture(legacy);
    legacy.exec(`
      ALTER TABLE tags DROP COLUMN description;
      ALTER TABLE chats DROP COLUMN user_managed_title;
      ALTER TABLE chats DROP COLUMN message_count;
      ALTER TABLE chats DROP COLUMN temporary;
      ALTER TABLE chats DROP COLUMN parent_chat_id;
      ALTER TABLE chats DROP COLUMN last_notification_at;
      DROP TABLE automation_chat_origins;
      ALTER TABLE automations DROP COLUMN revision;
      ALTER TABLE automations DROP COLUMN model_provider;
      ALTER TABLE automations DROP COLUMN model_id;
      ALTER TABLE automations DROP COLUMN thinking_level;
      PRAGMA user_version = 1;
    `);
    legacy.prepare(
      "INSERT INTO tags (id, position, name, color) VALUES (?, 0, ?, ?)",
    ).run(WORK_TAG_ID, "Work", "#60a5fa");
    legacy.close();

    const migrated = SessionStore.load(databaseFile);
    expect(migrated.tagCatalog()).toEqual([
      { id: WORK_TAG_ID, name: "Work", color: "#60a5fa" },
    ]);
    migrated.replaceTagCatalog({ tags: migrated.tagCatalog().map(tag => ({ ...tag, description: "Company and customer work." })) });
    expect(SessionStore.load(databaseFile).tagCatalog()).toEqual([{
      id: WORK_TAG_ID,
      name: "Work",
      description: "Company and customer work.",
      color: "#60a5fa",
    }]);
  });

  it("migrates existing databases to hidden-chat storage without losing chats", () => {
    const root = mkdtempSync(join(tmpdir(), "prom-store-"));
    const databaseFile = join(root, "promi.sqlite");
    const store = SessionStore.load(databaseFile);
    store.upsert({
      id: "chat-1",
      sessionFile: "",
      title: "Existing chat",
      kind: "chat",
      createdAt: 1,
      updatedAt: 2,
    });
    store.close();

    const legacy = new DatabaseSync(databaseFile);
    stripNativeProductRoleSchemaForLegacyFixture(legacy);
    legacy.exec(`
      ALTER TABLE chats DROP COLUMN temporary;
      ALTER TABLE chats DROP COLUMN parent_chat_id;
      ALTER TABLE chats DROP COLUMN last_notification_at;
      DROP TABLE automation_chat_origins;
      ALTER TABLE automations DROP COLUMN revision;
      ALTER TABLE automations DROP COLUMN model_provider;
      ALTER TABLE automations DROP COLUMN model_id;
      ALTER TABLE automations DROP COLUMN thinking_level;
      PRAGMA user_version = 4;
    `);
    legacy.close();

    const migrated = SessionStore.load(databaseFile);
    expect(migrated.get("chat-1")).toMatchObject({
      title: "Existing chat",
      temporary: false,
    });
  });

  it("migrates automations whose system prompt was appended after timestamp columns", () => {
    const root = mkdtempSync(join(tmpdir(), "prom-store-"));
    const databaseFile = join(root, "promi.sqlite");
    SessionStore.load(databaseFile).close();

    const legacy = new DatabaseSync(databaseFile);
    stripNativeProductRoleSchemaForLegacyFixture(legacy);
    legacy.exec(`
      DROP TABLE automation_runs;
      DROP TABLE automations;
      CREATE TABLE automations (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
        trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('schedule', 'webhook')),
        schedule_cron TEXT,
        schedule_timezone TEXT,
        prompt TEXT NOT NULL,
        run_visibility TEXT NOT NULL CHECK (run_visibility IN ('listed', 'hidden')),
        webhook_token TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        system_prompt TEXT NOT NULL DEFAULT '',
        CHECK (
          (trigger_kind = 'schedule' AND schedule_cron IS NOT NULL AND schedule_timezone IS NOT NULL) OR
          (trigger_kind = 'webhook' AND schedule_cron IS NULL AND schedule_timezone IS NULL)
        )
      ) STRICT;
      CREATE TABLE automation_runs (
        id TEXT PRIMARY KEY,
        automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
        session_id TEXT NOT NULL UNIQUE,
        trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('manual', 'schedule', 'webhook')),
        status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed')),
        triggered_at INTEGER NOT NULL,
        started_at INTEGER,
        completed_at INTEGER,
        error TEXT
      ) STRICT;
      INSERT INTO automations (
        id, name, enabled, trigger_kind, prompt, run_visibility, webhook_token,
        created_at, updated_at, system_prompt
      ) VALUES (
        'automation-1', 'Legacy webhook', 1, 'webhook', 'Handle the event', 'listed',
        'secret-token', 100, 200, 'Follow these rules'
      );
      ALTER TABLE chats DROP COLUMN parent_chat_id;
      ALTER TABLE chats DROP COLUMN last_notification_at;
      DROP TABLE automation_chat_origins;
      PRAGMA user_version = 7;
    `);
    legacy.close();

    SessionStore.load(databaseFile).close();
    const migrated = new DatabaseSync(databaseFile, { readOnly: true });
    expect(migrated.prepare(`
      SELECT prompt, run_visibility, trigger_kind, enabled, revision, created_at, updated_at
      FROM automations WHERE id = 'automation-1'
    `).get()).toEqual({
      // Former system prompts lead the single visible prompt.
      prompt: "Follow these rules\n\nHandle the event",
      run_visibility: "listed",
      // Retired webhook triggers become paused manual automations.
      trigger_kind: "manual",
      enabled: 0,
      revision: 3,
      created_at: 100,
      updated_at: 200,
    });
    expect(migrated.prepare("SELECT name FROM pragma_table_info('automations')").all())
      .not.toContainEqual({ name: "system_prompt" });
    migrated.close();
  });

  it("backfills message counts when upgrading existing chat metadata", () => {
    const root = mkdtempSync(join(tmpdir(), "prom-store-"));
    const databaseFile = join(root, "promi.sqlite");
    const manager = SessionManager.create(root, root, { id: "pi-session" });
    manager.appendMessage({
      role: "user",
      content: [{ type: "text", text: "Plan the release" }],
      timestamp: 1,
    });
    manager.appendMessage(testAssistantMessage(2));
    const sessionFile = manager.getSessionFile();
    if (!sessionFile) throw new Error("Expected a persistent session file");

    const store = SessionStore.load(databaseFile);
    store.upsert({
      id: "chat-1",
      sessionFile,
      title: "Planning",
      kind: "chat",
      createdAt: 1,
      updatedAt: 2,
      lastMessageAt: 2,
      tags: [],
      archived: false,
      trustedDirectories: [],
    });
    store.close();

    const legacy = new DatabaseSync(databaseFile);
    stripNativeProductRoleSchemaForLegacyFixture(legacy);
    legacy.exec(`
      DELETE FROM app_metadata WHERE key = 'message_counts_backfilled';
      ALTER TABLE chats DROP COLUMN message_count;
      ALTER TABLE chats DROP COLUMN temporary;
      ALTER TABLE chats DROP COLUMN parent_chat_id;
      ALTER TABLE chats DROP COLUMN last_notification_at;
      DROP TABLE automation_chat_origins;
      ALTER TABLE automations DROP COLUMN revision;
      ALTER TABLE automations DROP COLUMN model_provider;
      ALTER TABLE automations DROP COLUMN model_id;
      ALTER TABLE automations DROP COLUMN thinking_level;
      PRAGMA user_version = 3;
    `);
    legacy.close();

    expect(SessionStore.load(databaseFile).get("chat-1")?.messageCount).toBe(2);
  });

  it("preserves legacy tags without projecting them and retains archive state in product metadata", () => {
    const root = mkdtempSync(join(tmpdir(), "prom-store-"));
    const databaseFile = join(root, "promi.sqlite");
    const manager = SessionManager.create(root, root, { id: "pi-session" });
    manager.appendMessage({
      role: "user",
      content: [{ type: "text", text: "Plan the release" }],
      timestamp: 1,
    });
    manager.appendMessage(testAssistantMessage(2));
    const sessionFile = manager.getSessionFile();
    if (!sessionFile) throw new Error("Expected a persistent session file");
    const store = SessionStore.load(databaseFile);
    store.replaceTagCatalog({ tags: [
      {
        id: WORK_TAG_ID,
        name: "Work",
        description: "Company projects and customer work.",
        color: "#60a5fa",
      },
      {
        id: PLANNING_TAG_ID,
        name: "Planning",
        description: "Roadmaps, prioritization, and future work.",
        color: "#f59e0b",
      },
    ] });
    store.upsert({
      id: "chat-1",
      sessionFile,
      title: "Planning",
      kind: "chat",
      createdAt: 1,
      updatedAt: 2,
      lastMessageAt: 2,
      messageCount: 2,
      tags: [WORK_TAG_ID, PLANNING_TAG_ID],
      archived: true,
      trustedDirectories: [{ path: "/tmp/project", access: "read" }],
    });

    const reopened = SessionStore.load(databaseFile);
    expect(reopened.get("chat-1")?.tags).toEqual([WORK_TAG_ID, PLANNING_TAG_ID]);
    expect(reopened.productMetadata()).toEqual([
      {
        id: "chat-1",
        title: "Planning",
        kind: "chat",
        tags: [],
        archived: true,
        trustedDirectories: [{ path: "/tmp/project", access: "read" }],
        createdAt: 1,
        updatedAt: 2,
        lastMessageAt: 2,
        messageCount: 2,
        needsAttention: false,
      },
    ]);
    expect(SessionStore.load(databaseFile).tagCatalog()).toEqual([
      {
        id: WORK_TAG_ID,
        name: "Work",
        description: "Company projects and customer work.",
        color: "#60a5fa",
      },
      {
        id: PLANNING_TAG_ID,
        name: "Planning",
        description: "Roadmaps, prioritization, and future work.",
        color: "#f59e0b",
      },
    ]);

    store.replaceTagCatalog({ tags: store.tagCatalog().reverse() });
    expect(reopened.get("chat-1")?.tags).toEqual([WORK_TAG_ID, PLANNING_TAG_ID]);
    expect(SessionStore.load(databaseFile).tagCatalog().map((tag) => tag.id)).toEqual([
      PLANNING_TAG_ID,
      WORK_TAG_ID,
    ]);
  });

  it("preserves legacy tags when another store instance renames a chat", () => {
    const root = mkdtempSync(join(tmpdir(), "prom-store-"));
    const databaseFile = join(root, "promi.sqlite");
    const first = SessionStore.load(databaseFile);
    const second = SessionStore.load(databaseFile);

    first.replaceTagCatalog({ tags: [{ id: WORK_TAG_ID, name: "Work", color: "#60a5fa" }] });
    first.upsert({
      id: "chat-1",
      sessionFile: "",
      title: "Chat",
      kind: "chat",
      createdAt: 1,
      updatedAt: 1,
      tags: [WORK_TAG_ID],
    });
    second.patch("chat-1", { title: "Renamed elsewhere", updatedAt: 2 });
    expect(second.get("chat-1")?.tags).toEqual([WORK_TAG_ID]);
    expect(second.productMetadataFor("chat-1")?.tags).toEqual([]);
    expect(second.tagCatalog()).toEqual([
      { id: WORK_TAG_ID, name: "Work", color: "#60a5fa" },
    ]);

    second.replaceTagCatalog({ tags: [{ id: WORK_TAG_ID, name: "Projects", color: "#60a5fa",
      description: "Active implementation and delivery work." }] });
    expect(first.tagCatalog()).toEqual([{
      id: WORK_TAG_ID,
      name: "Projects",
      description: "Active implementation and delivery work.",
      color: "#60a5fa",
    }]);
    first.replaceTagCatalog({ tags: [] });
    expect(second.get("chat-1")?.tags).toEqual([]);
    expect(second.tagCatalog()).toEqual([]);
  });

  it("rejects an oversized legacy catalog without changing stored tags", () => {
    const root = mkdtempSync(join(tmpdir(), "prom-store-"));
    const store = SessionStore.load(join(root, "promi.sqlite"));
    store.replaceTagCatalog({
      tags: Array.from({ length: 100 }, (_, index) => ({
        id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
        name: `Tag ${String(index + 1)}`,
        color: "#60a5fa",
      })),
    });

    expect(() => store.replaceTagCatalog({ tags: [
      ...store.tagCatalog(), { id: "00000000-0000-4000-8000-000000000100", name: "One too many", color: "#f59e0b" },
    ] })).toThrow(/100/);
    expect(store.tagCatalog()).toHaveLength(100);
  });

  it("migrates name-based tags to shared stable IDs", () => {
    const root = mkdtempSync(join(tmpdir(), "prom-store-"));
    const databaseFile = join(root, "promi.sqlite");
    const indexFile = join(root, "chats.json");
    writeFileSync(indexFile, JSON.stringify({
      version: 3,
      sessions: [
        {
          id: "one",
          sessionFile: "",
          title: "One",
          kind: "chat",
          createdAt: 1,
          updatedAt: 1,
          tags: ["Work", "Planning"],
        },
        {
          id: "two",
          sessionFile: "",
          title: "Two",
          kind: "chat",
          createdAt: 1,
          updatedAt: 1,
          tags: ["work"],
        },
      ],
    }));

    const store = SessionStore.load(databaseFile, indexFile);
    const work = store.tagCatalog().find((tag) => tag.name === "Work");
    expect(store.tagCatalog()).toHaveLength(2);
    expect(work?.color).toMatch(/^#[\da-f]{6}$/i);
    expect(store.get("one")?.tags[0]).toBe(work?.id);
    expect(store.get("two")?.tags).toEqual([work?.id]);
    store.replaceTagCatalog({
      tags: store.tagCatalog().map((tag) =>
        tag.id === work?.id ? { ...tag, name: "Projects", color: "#2dd4bf" } : tag),
    });
    expect(store.get("one")?.tags[0]).toBe(work?.id);
    expect(store.tagCatalog().find((tag) => tag.id === work?.id)).toMatchObject({
      name: "Projects",
      color: "#2dd4bf",
    });
    expect(SessionStore.load(databaseFile).tagCatalog()).toEqual(store.tagCatalog());
  });

  it("appends chat info history while exposing only the latest title and description", () => {
    const root = mkdtempSync(join(tmpdir(), "prom-store-"));
    const databaseFile = join(root, "promi.sqlite");
    const store = SessionStore.load(databaseFile);
    store.upsert({
      id: "chat-1",
      sessionFile: "",
      title: "New chat",
      kind: "chat",
      createdAt: 1,
      updatedAt: 1,
    });

    store.appendInfo(
      "chat-1",
      { title: "Plugin design", description: "Designing an optional plugin system." },
      10,
    );
    store.appendInfo(
      "chat-1",
      { title: "Chat metadata", description: "Adding periodic title and description updates." },
      20,
    );

    const reloaded = SessionStore.load(databaseFile);
    expect(reloaded.get("chat-1")?.infos).toEqual([
      {
        title: "Plugin design",
        description: "Designing an optional plugin system.",
        createdAt: 10,
      },
      {
        title: "Chat metadata",
        description: "Adding periodic title and description updates.",
        createdAt: 20,
      },
    ]);
    expect(reloaded.productMetadata()[0]).toMatchObject({
      title: "Chat metadata",
      description: "Adding periodic title and description updates.",
    });
  });

  it("migrates string-only trusted directories to read-write grants", () => {
    const root = mkdtempSync(join(tmpdir(), "prom-store-"));
    const databaseFile = join(root, "promi.sqlite");
    const indexFile = join(root, "chats.json");
    writeFileSync(
      indexFile,
      JSON.stringify({
        version: 3,
        sessions: [{
          id: "chat-1",
          sessionFile: "",
          title: "Planning",
          kind: "chat",
          createdAt: 1,
          updatedAt: 2,
          trustedDirectories: ["/tmp/project"],
        }],
      }),
    );

    expect(SessionStore.load(databaseFile, indexFile).get("chat-1")?.trustedDirectories).toEqual([
      { path: "/tmp/project", access: "read-write" },
    ]);
  });

  it("nests sub-threads and forks durably and archives and restores a chat's family together", () => {
    const root = mkdtempSync(join(tmpdir(), "prom-store-"));
    const databaseFile = join(root, "promi.sqlite");
    let store = SessionStore.load(databaseFile);
    const chat = (id: string, extra: Record<string, unknown> = {}) => store.upsert({ id, sessionFile: "", title: id,
      kind: "chat", createdAt: 1, updatedAt: 1, lastMessageAt: 1, ...extra });
    chat("parent");
    chat("child", { parentChatId: "parent", parentRelation: "subthread" });
    chat("fork", { parentChatId: "parent", parentRelation: "fork" });
    chat("grandchild", { parentChatId: "child", parentRelation: "subthread" });
    chat("solo-archived", { parentChatId: "parent", parentRelation: "subthread", archived: true });
    // A chat merely derived from another (for example created without nesting) stays standalone.
    chat("derived", { parentChatId: "parent" });
    expect(store.productMetadataFor("child")).toMatchObject({ parentChatId: "parent", parentRelation: "subthread" });
    expect(store.productMetadataFor("fork")).toMatchObject({ parentRelation: "fork" });
    expect(store.productMetadataFor("derived")).not.toHaveProperty("parentRelation");
    store.close();

    store = SessionStore.load(databaseFile);
    const archived = (id: string) => store.get(id)?.archived;
    expect(store.setArchived("parent", true).map((session) => session.id).sort())
      .toEqual(["child", "fork", "grandchild", "parent"]);
    expect(["parent", "child", "fork", "grandchild", "solo-archived"].map(archived)).toEqual([true, true, true, true, true]);
    expect(archived("derived")).toBe(false);
    expect(store.get("grandchild")?.archivedByChatId).toBe("parent");

    // Restoring one child alone makes the user's choice its own; restoring the parent then skips it.
    store.setArchived("fork", false);
    expect(store.get("fork")).not.toHaveProperty("archivedByChatId");
    store.setArchived("fork", true);
    expect(store.setArchived("parent", false).map((session) => session.id).sort())
      .toEqual(["child", "grandchild", "parent"]);
    expect(["parent", "child", "fork", "grandchild", "solo-archived"].map(archived)).toEqual([false, false, true, false, true]);

    // A child that joins a project stops nesting; deleting a parent leaves its children as ordinary chats.
    store.patch("child", { parentRelation: undefined });
    expect(store.productMetadataFor("child")).not.toHaveProperty("parentRelation");
    store.remove("parent");
    expect(store.get("fork")).not.toHaveProperty("parentChatId");
    expect(store.productMetadataFor("fork")).not.toHaveProperty("parentRelation");
    store.close();
  });

  it("keeps a durable unread reply count that starts at the first unread reply and clears on view", () => {
    const root = mkdtempSync(join(tmpdir(), "prom-store-"));
    const databaseFile = join(root, "promi.sqlite");
    let store = SessionStore.load(databaseFile);
    store.upsert({ id: "main", sessionFile: "", title: "Main Chat", kind: "profile", createdAt: 1, updatedAt: 1,
      lastMessageAt: 1, lastViewedAt: 5 });
    expect(store.productMetadataFor("main")).toMatchObject({ needsAttention: false });
    expect(store.productMetadataFor("main")).not.toHaveProperty("unreadCount");

    applyCompletionPage(store, "main", { events: [{ startedAt: 10, at: 12, replies: 1 }] });
    const page = { events: [{ startedAt: 30, at: 32, replies: 2 }] };
    expect(applyCompletionPage(store, "main", page)).toBe(true);
    expect(store.productMetadataFor("main")).toMatchObject({ unreadCount: 3, firstUnreadAt: 10, needsAttention: true });
    store.close();

    store = SessionStore.load(databaseFile);
    expect(applyCompletionPage(store, "main", page)).toBe(false);
    expect(store.get("main")).toMatchObject({ lastCompletedAt: 32, unreadCount: 3, firstUnreadAt: 10 });
    store.patch("main", { lastViewedAt: 40, unreadCount: undefined, firstUnreadAt: undefined });
    expect(store.productMetadataFor("main")).toMatchObject({ needsAttention: false });
    expect(store.productMetadataFor("main")).not.toHaveProperty("unreadCount");
    applyCompletionPage(store, "main", { events: [{ startedAt: 50, at: 52, replies: 1 }] });
    expect(store.productMetadataFor("main")).toMatchObject({ unreadCount: 1, firstUnreadAt: 50 });
    // Deleting the chat takes its count with it.
    store.remove("main");
    store.close();
    const database = new DatabaseSync(databaseFile, { readOnly: true });
    expect(database.prepare("SELECT COUNT(*) AS n FROM chat_unread_replies").get()).toEqual({ n: 0 });
    database.close();
  });

  it("refreshes only the changed chat for activity writes and still picks up other connections", () => {
    const databaseFile = join(mkdtempSync(join(tmpdir(), "prom-store-index-")), "promi.sqlite");
    const store = SessionStore.load(databaseFile);
    const external = SessionStore.load(databaseFile);
    try {
      store.replaceTagCatalog({ tags: [{ id: WORK_TAG_ID, name: "Work", color: "#60a5fa" }] });
      store.upsert({ id: "other", sessionFile: "", title: "Other", kind: "chat", createdAt: 1, updatedAt: 1 });
      store.upsert({
        id: "active", sessionFile: "", title: "Active", kind: "chat", createdAt: 1, updatedAt: 1,
        parentChatId: "other", parentRelation: "subthread", tags: [WORK_TAG_ID],
        trustedDirectories: [{ path: "/tmp/project", access: "read" }],
        infos: [{ title: "Active", description: "In progress", createdAt: 1 }],
        resources: [{ title: "Report", description: "Progress", uri: "https://example.test/report" }],
      });

      const other = store.get("other");
      const original = store.get("active");
      expect(store.list().map(chat => chat.id)).toEqual(["other", "active"]);
      store.patch("active", { unreadCount: 3, firstUnreadAt: 10 });
      expect(store.get("active")).toMatchObject({ unreadCount: 3, firstUnreadAt: 10 });
      expect(store.get("other")).toBe(other);
      expect(store.list().map(chat => chat.id)).toEqual(["other", "active"]);
      store.patch("active", {
        lastViewedAt: 40, lastMessageAt: 30, unreadCount: undefined, firstUnreadAt: undefined,
      });
      expect(store.list().map(chat => chat.id)).toEqual(["active", "other"]);
      expect(store.get("other")).toBe(other);
      expect(store.get("active")).toStrictEqual({ ...original, lastViewedAt: 40, lastMessageAt: 30 });

      const beforeFailure = store.get("active");
      expect(() => store.patch("active", { title: "Rolled back", tags: [PLANNING_TAG_ID] })).toThrow(/unknown tag/);
      expect(store.get("active")).toBe(beforeFailure);

      external.patch("active", { title: "Renamed externally" });
      external.patch("other", { title: "Also renamed externally" });
      store.patch("active", { lastCompletedAt: 42 });
      expect(store.get("active")?.title).toBe("Renamed externally");
      expect(store.get("other")?.title).toBe("Also renamed externally");
      expect(store.list()).toStrictEqual(external.list());
      external.remove("active");
      expect(store.get("active")).toBeUndefined();
    } finally {
      external.close();
      store.close();
    }
  });

  it("sorts by the last message and derives attention from completions and notifications", () => {
    const root = mkdtempSync(join(tmpdir(), "prom-store-"));
    const store = SessionStore.load(join(root, "promi.sqlite"));
    store.upsert({
      id: "opened-recently",
      sessionFile: "",
      title: "Opened recently",
      kind: "chat",
      createdAt: 1,
      updatedAt: 100,
      lastMessageAt: 10,
      lastCompletedAt: 10,
      lastViewedAt: 10,
    });
    store.upsert({
      id: "new-message",
      sessionFile: "",
      title: "New message",
      kind: "chat",
      createdAt: 1,
      updatedAt: 20,
      lastMessageAt: 20,
      lastCompletedAt: 20,
      lastViewedAt: 5,
    });

    store.upsert({
      id: "new-notification",
      sessionFile: "",
      title: "New notification",
      kind: "chat",
      createdAt: 1,
      updatedAt: 30,
      lastMessageAt: 30,
      lastNotificationAt: 30,
      lastViewedAt: 5,
    });

    expect(store.list().map((session) => session.id)).toEqual([
      "new-notification",
      "new-message",
      "opened-recently",
    ]);
    expect(store.productMetadata().find((chat) => chat.id === "new-message"))
      .toMatchObject({
        needsAttention: true,
        lastMessageAt: 20,
        lastCompletedAt: 20,
      });

    expect(store.productMetadata().find((chat) => chat.id === "new-notification"))
      .toMatchObject({ needsAttention: true, lastMessageAt: 30 });

    store.patch("new-message", { lastViewedAt: 21 });
    expect(store.productMetadata().find((chat) => chat.id === "new-message"))
      .toMatchObject({ needsAttention: false });
  });

  it("migrates version 2 sessions with an empty per-chat trust list", () => {
    const root = mkdtempSync(join(tmpdir(), "prom-store-"));
    const sessionFile = join(root, "session.jsonl");
    const databaseFile = join(root, "promi.sqlite");
    const indexFile = join(root, "chats.json");
    writeFileSync(sessionFile, "{}\n");
    writeFileSync(
      indexFile,
      JSON.stringify({
        version: 2,
        sessions: [
          {
            id: "chat-1",
            sessionFile,
            title: "Existing chat",
            kind: "chat",
            createdAt: 1,
            updatedAt: 2,
            tags: [],
            archived: false,
          },
        ],
      }),
    );

    expect(SessionStore.load(databaseFile, indexFile).get("chat-1")?.trustedDirectories).toEqual([]);
  });

  it("keeps a profile whose runtime has not assigned its transcript yet", () => {
    const root = mkdtempSync(join(tmpdir(), "prom-store-"));
    const databaseFile = join(root, "promi.sqlite");
    const indexFile = join(root, "chats.json");
    writeFileSync(
      indexFile,
      JSON.stringify({
        version: 3,
        sessions: [
          {
            id: "profile",
            sessionFile: "",
            title: "Profile",
            kind: "profile",
            createdAt: 1,
            updatedAt: 2,
            tags: [],
            archived: false,
            trustedDirectories: [],
          },
        ],
      }),
    );

    expect(SessionStore.load(databaseFile, indexFile).profile()).toMatchObject({
      id: "profile",
      sessionFile: "",
    });
  });

  it("keeps valid chats when another metadata row is malformed", () => {
    const root = mkdtempSync(join(tmpdir(), "prom-store-"));
    const databaseFile = join(root, "promi.sqlite");
    const indexFile = join(root, "chats.json");
    writeFileSync(
      indexFile,
      JSON.stringify({
        version: 3,
        sessions: [
          {
            id: "chat-1",
            sessionFile: join(root, "missing.jsonl"),
            title: "Still listed",
            kind: "chat",
            createdAt: 1,
            updatedAt: 2,
            tags: [],
            archived: false,
            trustedDirectories: [],
          },
          {
            id: "broken",
            title: 42,
          },
        ],
      }),
    );

    const store = SessionStore.load(databaseFile, indexFile);
    expect(store.list()).toHaveLength(1);
    expect(store.get("chat-1")?.title).toBe("Still listed");
    expect(store.get("broken")).toBeUndefined();
  });
});
