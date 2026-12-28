import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { PluginLifecycle, type PluginLifecycleHost } from "../src/core/system/plugins/lifecycle.js";
import { ProfileTooNewError } from "../src/core/lifecycle/profile-version.js";
import { PROMI_PLUGIN_API_VERSIONS } from "../src/core/system/plugins/api-versions.js";

const SCHEMA = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function setup(options: { managedCatalog?: boolean; host?: Partial<PluginLifecycleHost> } = {}) {
  const root = mkdtempSync(join(tmpdir(), "promi-lifecycle-"));
  roots.push(root);
  const managedPluginsDir = join(root, "plugins");
  const source = join(root, "authoring", "task-board");
  writePlugin(source, "1.0.0");
  const applied: [string, true | undefined][] = [];
  const lifecycle = new PluginLifecycle(
    { managedPluginsDir, agentPluginRoots: options.managedCatalog ? [] : [join(managedPluginsDir, "active")] },
    {
      owner: () => undefined,
      apply: async (id, enabled, publishSelection) => { publishSelection(); applied.push([id, enabled]); },
      problem: () => undefined,
      ...options.host,
    },
  );
  return { root, managedPluginsDir, source, lifecycle, applied };
}

function writePlugin(root: string, version: string, extra: Record<string, unknown> = {}): void {
  mkdirSync(join(root, "skills", "task-board"), { recursive: true });
  writeFileSync(join(root, "plugin.json"), JSON.stringify({
    $schema: SCHEMA, name: "task-board", version, description: "Tasks",
    extensions: { "com.promi": { displayName: "My Tasks" } }, ...extra,
  }));
  writeFileSync(join(root, "skills", "task-board", "SKILL.md"), `---\nname: task-board\ndescription: Track tasks ${version}\n---\n`);
}

const live = (managedPluginsDir: string) => realpathSync(join(managedPluginsDir, "active", "task-board"));
const copy = (managedPluginsDir: string, id: string | undefined) => realpathSync(join(managedPluginsDir, "task-board", ".copies", String(id)));
const record = (managedPluginsDir: string) => JSON.parse(readFileSync(join(managedPluginsDir, "lifecycle.json"), "utf8")) as Record<string, unknown>;

describe("local plugin lifecycle", () => {
  it("does not install a replacement copy or accept a different data risk from an open card", async () => {
    const { lifecycle, source, applied } = setup();
    await lifecycle.run({ action: "prepare", source });
    const original = lifecycle.inspect()[0]?.pending?.id;
    if (!original) throw new Error("missing prepared plugin");
    writePlugin(source, "2.0.0");
    await lifecycle.run({ action: "prepare", source });
    const id = lifecycle.inspect()[0]?.pending?.id;
    if (!id) throw new Error("missing replacement plugin");
    const install = { action: "activate", plugin: "task-board" } as const;
    await expect(lifecycle.run({ ...install, reviewed: { id: original, data: null } })).rejects.toThrow(/review it again/i);
    await expect(lifecycle.run({ ...install, reviewed: { id, data: { version: 2, copy: original } }, acceptDataDowngrade: true })).rejects.toThrow(/review it again/i);
    expect(applied).toHaveLength(0);
    await lifecycle.run({ ...install, reviewed: { id, data: null } });
    expect(lifecycle.inspect()[0]?.current?.id).toBe(id);
  });

  it("keeps one current, previous and pending copy per plugin and switches them by name", async () => {
    const { managedPluginsDir, source, lifecycle, applied } = setup();
    const slot = (name: "current" | "previous" | "pending") => lifecycle.inspect()[0]?.[name]?.id;

    await expect(lifecycle.run({ action: "prepare", source }))
      .resolves.toMatchObject({ plugin: "task-board", version: "1.0.0", files: 2, status: "pending", message: "task-board 1.0.0 is checked and waiting. Activate it to make it live." });
    const first = slot("pending");
    expect(first).toMatch(/^[0-9a-f]{16}$/);
    // Nothing is live until activation, and no revision id is needed to activate.
    expect(existsSync(join(managedPluginsDir, "active", "task-board"))).toBe(false);
    await expect(lifecycle.run({ action: "activate", plugin: "task-board" }))
      .resolves.toMatchObject({ current: first, title: "My Tasks is on", message: "Version 1.0.0 is ready to use." });
    expect(readlinkSync(join(managedPluginsDir, "task-board", "current"))).toBe(join(".copies", String(first)));
    expect(readlinkSync(join(managedPluginsDir, "active", "task-board"))).toBe(join("..", "task-board", "current"));
    expect(live(managedPluginsDir)).toBe(copy(managedPluginsDir, first));
    expect(existsSync(join(managedPluginsDir, "task-board", "pending"))).toBe(false);

    // Preparing identical content is a no-op and never uses up the rollback copy.
    await expect(lifecycle.run({ action: "prepare", source })).resolves.toMatchObject({ status: "unchanged" });
    expect(slot("pending")).toBeUndefined();

    // Editing the source folder never changes the installed copy.
    writePlugin(source, "2.0.0");
    expect(readFileSync(join(live(managedPluginsDir), "plugin.json"), "utf8")).toContain("1.0.0");
    await lifecycle.run({ action: "prepare", source });
    const second = slot("pending");
    expect(second).not.toBe(first);
    await expect(lifecycle.run({ action: "activate", plugin: "task-board" }))
      .resolves.toMatchObject({ current: second, previous: first, title: "My Tasks is on", message: "Version 2.0.0 is ready to use." });

    // A third version replaces the oldest copy: only current and previous are kept.
    writePlugin(source, "3.0.0");
    await lifecycle.run({ action: "prepare", source });
    const third = slot("pending");
    expect(readdirSync(join(managedPluginsDir, "task-board", ".copies")).sort()).toEqual([first, second, third].sort());
    await lifecycle.run({ action: "activate", plugin: "task-board" });
    expect(readdirSync(join(managedPluginsDir, "task-board", ".copies")).sort()).toEqual([second, third].sort());

    await expect(lifecycle.run({ action: "rollback", plugin: "task-board" }))
      .resolves.toMatchObject({ current: second, previous: third, title: "My Tasks switched versions", message: "Switched back to version 2.0.0." });
    expect(readFileSync(join(live(managedPluginsDir), "plugin.json"), "utf8")).toContain("2.0.0");

    await expect(lifecycle.run({ action: "remove", plugin: "task-board" }))
      .resolves.toMatchObject({ enabled: false, title: "My Tasks is off", message: "You can turn My Tasks back on from Settings → Plugins." });
    expect(existsSync(join(managedPluginsDir, "active", "task-board"))).toBe(false);
    expect(existsSync(join(managedPluginsDir, "task-board", "current"))).toBe(true);
    await expect(lifecycle.run({ action: "rollback", plugin: "task-board" })).resolves.toMatchObject({ current: third, enabled: true });
    await lifecycle.run({ action: "remove", plugin: "task-board" });
    await expect(lifecycle.run({ action: "restore", plugin: "task-board" }))
      .resolves.toMatchObject({ current: third, title: "My Tasks is back on", message: "Version 3.0.0 is ready to use." });
    await expect(lifecycle.run({ action: "restore", plugin: "task-board" })).rejects.toThrow("task-board is already on");

    expect(applied).toEqual([
      ["task-board", true], ["task-board", true], ["task-board", true], ["task-board", true],
      ["task-board", undefined], ["task-board", true], ["task-board", undefined], ["task-board", true],
    ]);
    expect(lifecycle.inspect()).toEqual([{
      plugin: "task-board",
      enabled: true,
      current: expect.objectContaining({ id: third, version: "3.0.0", source }),
      previous: expect.objectContaining({ id: second, version: "2.0.0" }),
    }]);
    expect(record(managedPluginsDir).version).toBe(3);
  });

  it("reports why an activated plugin is unavailable without offering to open its panel", async () => {
    const { lifecycle, source } = setup({
      host: { problem: () => "Code approval is required.", hasCanvasPanel: () => true },
    });
    await lifecycle.run({ action: "prepare", source });
    await expect(lifecycle.run({ action: "activate", plugin: "task-board" })).resolves.toMatchObject({
      title: "My Tasks is unavailable",
      message: "Code approval is required.",
    });
  });

  it("refuses invalid, unsafe, incompatible, reserved or conflicting plugins without changing the live copy", async () => {
    const { root, managedPluginsDir, source, lifecycle } = setup();
    await lifecycle.run({ action: "prepare", source });
    await lifecycle.run({ action: "activate", plugin: "task-board" });
    const good = lifecycle.inspect()[0]?.current?.id;

    writeFileSync(join(source, "plugin.json"), JSON.stringify({ $schema: SCHEMA, version: "broken" }));
    await expect(lifecycle.run({ action: "prepare", source })).rejects.toThrow("The plugin is invalid");

    writePlugin(source, "3.0.0");
    symlinkSync("/etc/hosts", join(source, "hosts"));
    await expect(lifecycle.run({ action: "prepare", source })).rejects.toThrow("hosts is a symbolic link; an installed plugin must be self-contained");
    rmSync(join(source, "hosts"));

    const unsupportedApi = Math.max(...PROMI_PLUGIN_API_VERSIONS) + 1;
    writePlugin(source, "3.0.0", { extensions: { "com.promi": { apiVersion: unsupportedApi } } });
    await expect(lifecycle.run({ action: "prepare", source })).rejects.toThrow(`It needs Promi plugin API ${unsupportedApi}`);

    writePlugin(source, "3.0.0", { extensions: { "com.promi": { package: "./tools" } } });
    await expect(lifecycle.run({ action: "prepare", source })).rejects.toThrow("a local package must be under ./com.promi/");

    await expect(lifecycle.run({ action: "prepare", source: join(root, "missing") })).rejects.toThrow("has no plugin.json");
    await expect(lifecycle.run({ action: "activate", plugin: "task-board" })).rejects.toThrow("Nothing of task-board is waiting to be activated; prepare it first");
    expect(live(managedPluginsDir)).toBe(copy(managedPluginsDir, good));
    expect(lifecycle.inspect()[0]).toMatchObject({ enabled: true, current: { id: good } });
    expect(lifecycle.inspect()[0]?.pending).toBeUndefined();
    const staging = join(managedPluginsDir, ".staging");
    expect(existsSync(staging) ? readdirSync(staging) : []).toEqual([]);

    // Names the storage layout uses itself are refused.
    const reserved = join(root, "authoring", "active");
    mkdirSync(reserved, { recursive: true });
    writeFileSync(join(reserved, "plugin.json"), JSON.stringify({ $schema: SCHEMA, name: "active", version: "1.0.0", description: "Reserved" }));
    await expect(lifecycle.run({ action: "prepare", source: reserved })).rejects.toThrow("Plugin name active is reserved");

    const taken = setup({ host: { owner: () => "built-in" } });
    await expect(taken.lifecycle.run({ action: "prepare", source: taken.source })).rejects.toThrow("Another plugin already uses the name task-board");
    const managed = setup({ managedCatalog: true });
    await expect(managed.lifecycle.run({ action: "prepare", source: managed.source })).rejects.toThrow("PROMI_PLUGIN_DIRS replaces this Promi's plugin roots");
  });

  it("refuses a lifecycle record written by a newer Promi", async () => {
    const { managedPluginsDir, source, lifecycle } = setup();
    mkdirSync(managedPluginsDir, { recursive: true });
    writeFileSync(join(managedPluginsDir, "lifecycle.json"), JSON.stringify({ version: 4, plugins: {} }));
    await expect(lifecycle.run({ action: "prepare", source })).rejects.toBeInstanceOf(ProfileTooNewError);
    expect(record(managedPluginsDir)).toEqual({ version: 4, plugins: {} });
  });

  it("migrates revision storage to current and previous copies, keeping a backup and finishing an interrupted move", () => {
    const { lifecycle, managedPluginsDir, source } = setup();
    const revisions = join(managedPluginsDir, "revisions", "task-board");
    const revision = (id: string, version: string) => {
      writePlugin(join(revisions, id), version);
      return { id, preparedAt: "2026-01-01T00:00:00.000Z", source, version };
    };
    const [old, previous, active] = [revision("1111111111111111", "1.0.0"), revision("2222222222222222", "2.0.0"), revision("3333333333333333", "3.0.0")];
    // A removed plugin keeps its last live revision, turned off.
    const removed = join(managedPluginsDir, "revisions", "notes");
    mkdirSync(join(removed, "4444444444444444"), { recursive: true });
    const legacy = {
      version: 2,
      plugins: {
        "task-board": { active: active.id, previous: previous.id, revisions: [old, previous, active], data: { version: 2, revision: active.id } },
        notes: { previous: "4444444444444444", revisions: [{ id: "4444444444444444", preparedAt: "2026-01-01T00:00:00.000Z", source, version: "0.1.0" }] },
      },
    };
    writeFileSync(join(managedPluginsDir, "lifecycle.json"), JSON.stringify(legacy));
    mkdirSync(join(managedPluginsDir, "active"), { recursive: true });
    symlinkSync(join("..", "revisions", "task-board", active.id), join(managedPluginsDir, "active", "task-board"), "dir");

    expect(lifecycle.inspect()).toContainEqual({
      plugin: "task-board", enabled: true, current: active, previous,
      data: { version: 2, copy: active.id, pluginVersion: active.version },
    });
    expect(record(managedPluginsDir)).toEqual(legacy);
    expect(existsSync(join(managedPluginsDir, "lifecycle.v2.backup.json"))).toBe(false);

    PluginLifecycle.prepareStorage({ managedPluginsDir, agentPluginRoots: [join(managedPluginsDir, "active")] });

    expect(JSON.parse(readFileSync(join(managedPluginsDir, "lifecycle.v2.backup.json"), "utf8"))).toEqual(legacy);
    expect(record(managedPluginsDir)).toEqual({
      version: 3,
      plugins: {
        "task-board": { enabled: true, current: active, previous, data: { version: 2, copy: active.id, pluginVersion: "3.0.0" } },
        notes: { enabled: false, current: expect.objectContaining({ id: "4444444444444444" }) },
      },
    });
    expect(readFileSync(join(live(managedPluginsDir), "plugin.json"), "utf8")).toContain("3.0.0");
    expect(readFileSync(join(managedPluginsDir, "task-board", "previous", "plugin.json"), "utf8")).toContain("2.0.0");
    expect(existsSync(join(managedPluginsDir, "active", "notes"))).toBe(false);
    expect(existsSync(join(managedPluginsDir, "notes", "current"))).toBe(true);
    // Older revisions are gone with the old layout.
    expect(existsSync(join(managedPluginsDir, "revisions"))).toBe(false);
    expect(readdirSync(join(managedPluginsDir, "task-board", ".copies")).sort()).toEqual([previous.id, active.id]);

    // Interrupted after the record was written: the next start moves the copy it still needs.
    rmSync(join(managedPluginsDir, "task-board"), { recursive: true });
    writePlugin(join(revisions, previous.id), "2.0.0");
    writePlugin(join(revisions, active.id), "3.0.0");
    PluginLifecycle.prepareStorage({ managedPluginsDir, agentPluginRoots: [join(managedPluginsDir, "active")] });
    expect(readFileSync(join(live(managedPluginsDir), "plugin.json"), "utf8")).toContain("3.0.0");
    expect(existsSync(join(managedPluginsDir, "revisions"))).toBe(false);
  });

  it("keeps plugin data versions apart from code and refuses older code over newer data unless accepted", async () => {
    const { managedPluginsDir, source, lifecycle } = setup();
    await lifecycle.run({ action: "prepare", source });
    await lifecycle.run({ action: "activate", plugin: "task-board" });
    const plain = lifecycle.inspect()[0]?.current?.id;

    writePlugin(source, "2.0.0", { extensions: { "com.promi": { dataVersion: 1 } } });
    await expect(lifecycle.run({ action: "prepare", source })).resolves.toMatchObject({ dataVersion: 1 });
    await expect(lifecycle.run({ action: "activate", plugin: "task-board" }))
      .resolves.toMatchObject({ message: expect.stringContaining("It uses plugin data version 1. Switching back keeps the newer data format.") });
    const one = lifecycle.inspect()[0]?.current?.id;
    writePlugin(source, "3.0.0", { extensions: { "com.promi": { dataVersion: 2 } } });
    await lifecycle.run({ action: "prepare", source });
    await lifecycle.run({ action: "activate", plugin: "task-board" });
    const two = lifecycle.inspect()[0]?.current?.id;
    expect(lifecycle.inspect()[0]).toMatchObject({ current: { id: two }, previous: { id: one }, data: { version: 2, copy: two, pluginVersion: "3.0.0" } });
    expect(plain).not.toBe(one);

    // Rolling back the code would run data-version-1 code over data version 2.
    expect(lifecycle.dataRisk("task-board")).toBe(
      "task-board 2.0.0 reads data version 1, but task-board 3.0.0 already used data version 2. " +
      "Changing code does not change the plugin's data back, so this copy may misread or damage it. " +
      "Restore the plugin's data from a copy first if you have one.",
    );
    await expect(lifecycle.run({ action: "rollback", plugin: "task-board" })).rejects.toThrow("It was not rolled back; confirm the data risk to roll back anyway.");
    // A waiting copy with no data version is checked the same way when activated.
    writePlugin(source, "1.0.0");
    await lifecycle.run({ action: "prepare", source });
    expect(lifecycle.dataRisk("task-board", "pending")).toContain("task-board 1.0.0 declares no data version");
    await expect(lifecycle.run({ action: "activate", plugin: "task-board" })).rejects.toThrow("It was not activated; confirm the data risk to activate it anyway.");
    expect(live(managedPluginsDir)).toBe(copy(managedPluginsDir, two));

    await expect(lifecycle.run({ action: "rollback", plugin: "task-board", acceptDataDowngrade: true }))
      .resolves.toMatchObject({ current: one, message: expect.stringContaining("This version may misread newer plugin data.") });
    // The data version never goes down with the code, so going forward again needs no confirmation.
    expect(lifecycle.inspect()[0]?.data).toEqual({ version: 2, copy: two, pluginVersion: "3.0.0" });
    await expect(lifecycle.run({ action: "rollback", plugin: "task-board" })).resolves.toMatchObject({ current: two });

    writePlugin(source, "4.0.0", { extensions: { "com.promi": { dataVersion: "two" } } });
    await expect(lifecycle.run({ action: "prepare", source })).rejects.toThrow("The plugin is invalid");
  });
});
