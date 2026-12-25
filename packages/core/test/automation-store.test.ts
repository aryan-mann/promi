import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { AutomationStore } from "../src/features/automations/store.js";
import { PROMI_DATABASE_VERSION, SessionStore } from "../src/core/chats/session-store.js";
import { stripNativeProductRoleSchemaForLegacyFixture } from "./strip-native-product-role-schema-for-legacy-fixture.js";

const executionSettings = {
  model: { provider: "test", id: "test-model" },
  thinkingLevel: "off" as const,
};

describe("AutomationStore", () => {
  it("persists definitions and run lifecycle in the shared database", () => {
    const root = mkdtempSync(join(tmpdir(), "promi-automations-"));
    const databaseFile = join(root, "promi.sqlite");
    SessionStore.load(databaseFile).close();
    const store = new AutomationStore(databaseFile);

    const created = store.create({
      ...executionSettings,
      name: "Review pull requests",
      enabled: true,
      trigger: { kind: "manual" },
      prompt: "Review the open pull requests.",
      runVisibility: "hidden",
    });
    expect(created).toMatchObject(executionSettings);

    const updated = store.update(created.id, {
      trigger: { kind: "schedule", cron: "0 20 * * *", timezone: "America/Los_Angeles" },
      runVisibility: "listed",
    }, created.revision);
    expect(updated).toMatchObject({
      id: created.id,
      trigger: { kind: "schedule", cron: "0 20 * * *" },
      prompt: "Review the open pull requests.",
      runVisibility: "listed",
    });

    const manual = store.update(created.id, { trigger: { kind: "manual" } }, updated!.revision);
    expect(manual?.trigger).toEqual({ kind: "manual" });

    const run = store.createRun(created.id, "manual", 100);
    store.updateRun(run.id, { status: "running", startedAt: 110 });
    store.updateRun(run.id, { status: "completed", completedAt: 120 });
    expect(store.getRun(run.id)).toMatchObject({
      sessionId: run.sessionId,
      status: "completed",
      startedAt: 110,
      completedAt: 120,
    });
    expect(store.list()[0]?.lastRunAt).toBe(100);

    store.close();
  });

  it("round-trips manual input schemas and clears them explicitly or on schedule transition", () => {
    const root = mkdtempSync(join(tmpdir(), "promi-automation-input-schema-"));
    const databaseFile = join(root, "promi.sqlite");
    SessionStore.load(databaseFile).close();
    let store = new AutomationStore(databaseFile);
    const inputSchema = {
      type: "object",
      properties: { issue: { type: "string" }, count: { type: "integer", minimum: 1 } },
      required: ["issue"],
    };
    const created = store.create({
      ...executionSettings,
      name: "Manual with input",
      enabled: true,
      trigger: { kind: "manual" },
      prompt: "Process input",
      inputSchema,
      runVisibility: "listed",
    });
    expect(created.inputSchema).toEqual(inputSchema);
    store.close();
    store = new AutomationStore(databaseFile);
    expect(store.get(created.id)?.inputSchema).toEqual(inputSchema);
    expect(store.list()[0]?.inputSchema).toEqual(inputSchema);
    expect(store.listPage("Manual with input", 1, 0)[0]?.inputSchema).toEqual(inputSchema);
    const unchanged = store.update(created.id, { name: "Renamed" }, created.revision)!;
    expect(unchanged.inputSchema).toEqual(inputSchema);
    const replacement = { type: "object", properties: { title: { type: "string" } } };
    const replaced = store.update(created.id, { inputSchema: replacement }, unchanged.revision)!;
    expect(replaced.inputSchema).toEqual(replacement);
    const cleared = store.update(created.id, { inputSchema: null }, replaced.revision)!;
    expect(cleared).not.toHaveProperty("inputSchema");
    const restored = store.update(created.id, { inputSchema }, cleared.revision)!;
    const scheduled = store.update(created.id, {
      trigger: { kind: "schedule", cron: "0 9 * * *", timezone: "UTC" },
    }, restored.revision)!;
    expect(scheduled).not.toHaveProperty("inputSchema");
    store.close();
    const database = new DatabaseSync(databaseFile);
    expect(database.prepare("SELECT input_schema FROM automations WHERE id = ?").get(created.id))
      .toEqual({ input_schema: null });
    database.close();
  });

  it("migrates v15 manual definitions without an input schema", () => {
    const root = mkdtempSync(join(tmpdir(), "promi-automation-v15-input-migration-"));
    const databaseFile = join(root, "promi.sqlite");
    SessionStore.load(databaseFile).close();
    let store = new AutomationStore(databaseFile);
    const original = store.create({
      ...executionSettings,
      name: "Old manual",
      enabled: true,
      trigger: { kind: "manual" },
      prompt: "Run",
      runVisibility: "hidden",
    });
    store.close();
    const legacy = new DatabaseSync(databaseFile);
    stripNativeProductRoleSchemaForLegacyFixture(legacy);
    legacy.exec("ALTER TABLE automations DROP COLUMN input_schema; PRAGMA user_version = 15;");
    legacy.close();

    SessionStore.load(databaseFile).close();
    store = new AutomationStore(databaseFile);
    expect(store.get(original.id)).toEqual(original);
    expect(store.get(original.id)).not.toHaveProperty("inputSchema");
    const schema = { type: "object", properties: { task: { type: "string" } } };
    expect(store.update(original.id, { inputSchema: schema }, original.revision)?.inputSchema)
      .toEqual(schema);
    store.close();
    const migrated = new DatabaseSync(databaseFile);
    expect(migrated.prepare("PRAGMA user_version").get()).toEqual({ user_version: PROMI_DATABASE_VERSION });
    expect(migrated.prepare("SELECT input_schema FROM automations WHERE id = ?").get(original.id))
      .toEqual({ input_schema: JSON.stringify(schema) });
    migrated.close();
  });

  it("creates v12 automation columns while migrating a pre-automation database", () => {
    const root = mkdtempSync(join(tmpdir(), "promi-pre-automation-migration-"));
    const databaseFile = join(root, "promi.sqlite");
    SessionStore.load(databaseFile).close();
    const legacy = new DatabaseSync(databaseFile);
    stripNativeProductRoleSchemaForLegacyFixture(legacy);
    legacy.exec(`
      DROP TABLE automation_chat_origins;
      DROP TABLE automation_runs;
      DROP TABLE automations;
      ALTER TABLE chats DROP COLUMN parent_chat_id;
      ALTER TABLE chats DROP COLUMN last_notification_at;
      PRAGMA user_version = 5;
    `);
    legacy.close();

    SessionStore.load(databaseFile).close();
    const store = new AutomationStore(databaseFile);
    expect(store.create({
      ...executionSettings,
      name: "Post-migration automation",
      enabled: false,
      trigger: { kind: "manual" },
      prompt: "Run",
      runVisibility: "hidden",
    })).toMatchObject(executionSettings);
    store.close();
  });

  it("migrates v10 definitions and run provenance, moving system instructions to the top of the prompt", () => {
    const root = mkdtempSync(join(tmpdir(), "promi-automation-revisions-"));
    const databaseFile = join(root, "promi.sqlite");
    SessionStore.load(databaseFile).close();
    let store = new AutomationStore(databaseFile);
    const original = store.create({ ...executionSettings, name: "Existing schedule", enabled: true,
      trigger: { kind: "schedule", cron: "0 8 * * *", timezone: "America/Los_Angeles" },
      prompt: "Keep this too", runVisibility: "hidden" });
    const run = store.createRun(original.id, "manual");
    store.close();
    const legacy = new DatabaseSync(databaseFile);
    stripNativeProductRoleSchemaForLegacyFixture(legacy);
    legacy.exec(`
      DROP TABLE automation_chat_origins;
      ALTER TABLE automations DROP COLUMN revision;
      ALTER TABLE automations DROP COLUMN input_schema;
      ALTER TABLE automations DROP COLUMN model_provider;
      ALTER TABLE automations DROP COLUMN model_id;
      ALTER TABLE automations DROP COLUMN thinking_level;
      ALTER TABLE chats DROP COLUMN last_notification_at;
      ALTER TABLE automations ADD COLUMN system_prompt TEXT NOT NULL DEFAULT '';
      UPDATE automations SET system_prompt = '  Keep this  ';
      PRAGMA user_version = 10;
    `);
    legacy.close();
    SessionStore.load(databaseFile).close();
    store = new AutomationStore(databaseFile);
    const { model: _model, thinkingLevel: _thinkingLevel, ...legacyOriginal } = original;
    expect(store.get(original.id)).toEqual({
      ...legacyOriginal, prompt: "Keep this\n\nKeep this too", revision: 2, lastRunAt: run.triggeredAt,
    });
    expect(store.isRunChat(run.sessionId)).toBe(true);
    expect(store.delete(original.id, 2)).toBe(true);
    expect(store.isRunChat(run.sessionId)).toBe(true);
    const chats = SessionStore.load(databaseFile);
    chats.upsert({ id: run.sessionId, kind: "chat", sessionFile: "", title: "Older run", createdAt: 1, updatedAt: 1 });
    expect(chats.productMetadataFor(run.sessionId)?.automationRun).toBe(true);
    chats.close();
    store.close();
  });

  it("retires v27 webhook automations as paused manual definitions while keeping run history", () => {
    const root = mkdtempSync(join(tmpdir(), "promi-automation-webhook-retirement-"));
    const databaseFile = join(root, "promi.sqlite");
    SessionStore.load(databaseFile).close();
    let store = new AutomationStore(databaseFile);
    const original = store.create({ ...executionSettings, name: "Event handler", enabled: true,
      trigger: { kind: "manual" }, prompt: "Handle the event", runVisibility: "listed" });
    const run = store.createRun(original.id, "manual", 100);
    store.close();
    const legacy = new DatabaseSync(databaseFile);
    stripNativeProductRoleSchemaForLegacyFixture(legacy);
    legacy.prepare("UPDATE automations SET trigger_kind = 'webhook' WHERE id = ?").run(original.id);
    legacy.prepare("UPDATE automation_runs SET trigger_kind = 'webhook' WHERE id = ?").run(run.id);
    legacy.exec("PRAGMA user_version = 27;");
    legacy.close();

    SessionStore.load(databaseFile).close();
    store = new AutomationStore(databaseFile);
    expect(store.get(original.id)).toMatchObject({
      trigger: { kind: "manual" },
      enabled: false,
      revision: original.revision + 1,
      prompt: "Handle the event",
    });
    expect(store.history(original.id)).toEqual([expect.objectContaining({ id: run.id, triggerKind: "webhook" })]);
    store.close();
  });

  it("paginates each automation's history before applying limits", () => {
    const root = mkdtempSync(join(tmpdir(), "promi-automation-history-"));
    const databaseFile = join(root, "promi.sqlite");
    SessionStore.load(databaseFile).close();
    const store = new AutomationStore(databaseFile);
    const first = store.create({ ...executionSettings, name: "First", enabled: false, trigger: { kind: "manual" }, prompt: "First", runVisibility: "hidden" });
    const second = store.create({ ...executionSettings, name: "Second", enabled: false, trigger: { kind: "manual" }, prompt: "Second", runVisibility: "hidden" });
    const old = store.createRun(first.id, "manual", 1);
    store.createRun(first.id, "manual", 2);
    for (let i = 0; i < 205; i++) store.createRun(second.id, "manual", i + 10);
    expect(store.listRuns().some((item) => item.automationId === first.id)).toBe(false);
    expect(store.history(first.id, 1, 1).map((item) => item.id)).toEqual([old.id]);
    expect(store.listPage("First", 1, 0).map((item) => item.id)).toEqual([first.id]);
    store.close();
  });

  it("migrates v6 automation definitions that predate system prompts", () => {
    const root = mkdtempSync(join(tmpdir(), "promi-automations-migration-"));
    const databaseFile = join(root, "promi.sqlite");
    SessionStore.load(databaseFile).close();
    const legacy = new DatabaseSync(databaseFile);
    stripNativeProductRoleSchemaForLegacyFixture(legacy);
    legacy.exec(`
      DROP TABLE automation_chat_origins;
      ALTER TABLE automations DROP COLUMN revision;
      ALTER TABLE automations DROP COLUMN input_schema;
      ALTER TABLE chats DROP COLUMN parent_chat_id;
      ALTER TABLE chats DROP COLUMN last_notification_at;
      PRAGMA user_version = 6;
    `);
    legacy.close();

    SessionStore.load(databaseFile).close();
    const store = new AutomationStore(databaseFile);
    const created = store.create({
      ...executionSettings,
      name: "Migrated automation",
      enabled: true,
      trigger: { kind: "manual" },
      prompt: "Run the task.",
      runVisibility: "hidden",
    });
    expect(created).not.toHaveProperty("systemPrompt");
    expect(store.get(created.id)?.prompt).toBe("Run the task.");
    store.close();
  });
});
