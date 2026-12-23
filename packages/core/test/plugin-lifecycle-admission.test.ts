import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { pluginLifecycleInspectSchema, type PluginLifecycleRequest } from "@promi/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PluginLifecycle, type PluginLifecycleHost } from "../src/core/system/plugins/lifecycle.js";

// UNIT tests: real scratch storage/discovery links, controlled host collaborators. No service,
// manager, Pi loader, HTTP, credentials or plugin execution is involved.
const SCHEMA = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function writePlugin(root: string, version: string): void {
  mkdirSync(join(root, "skills", "task-board"), { recursive: true });
  writeFileSync(join(root, "plugin.json"), JSON.stringify({ $schema: SCHEMA, name: "task-board", version, description: "Tasks" }));
  writeFileSync(join(root, "skills", "task-board", "SKILL.md"), `---\nname: task-board\ndescription: Track tasks ${version}\n---\n`);
}

// Same self-contained manifest + skill fixture as plugin-lifecycle.test.ts.
function setup(hooks: Partial<PluginLifecycleHost> = {}) {
  const root = mkdtempSync(join(tmpdir(), "promi-lifecycle-admission-"));
  roots.push(root);
  const managedPluginsDir = join(root, "plugins");
  const source = join(root, "authoring", "task-board");
  writePlugin(source, "1.0.0");
  const host: PluginLifecycleHost = {
    owner: vi.fn(() => undefined),
    apply: vi.fn<PluginLifecycleHost["apply"]>(async (_id, _enabled, publishSelection) => { publishSelection(); }),
    problem: () => undefined,
    ...hooks,
  };
  const lifecycle = new PluginLifecycle({ managedPluginsDir, agentPluginRoots: [join(managedPluginsDir, "active")] }, host);
  return { root, managedPluginsDir, source, lifecycle, host };
}

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function gate() {
  const denied = new Error("mutation denied");
  const state = {
    blocked: false,
    stale: false,
    failedTargets: new Set<string>(),
    pending: 0,
    admissions: [] as (string | undefined)[],
    checks: [] as (string | undefined)[],
    releases: [] as ReturnType<typeof vi.fn>[],
  };
  const hooks: Partial<PluginLifecycleHost> = {
    reserveMutation(plugin) {
      state.admissions.push(plugin);
      if (state.blocked || (plugin !== undefined && state.failedTargets.has(plugin))) throw denied;
      state.pending++;
      let released = false;
      const release = vi.fn(() => {
        if (released) return;
        released = true;
        state.pending--;
      });
      state.releases.push(release);
      return release;
    },
    assertMutationCurrent(plugin) {
      state.checks.push(plugin);
      if (state.stale || state.blocked || (plugin !== undefined && state.failedTargets.has(plugin))) throw denied;
    },
  };
  const beginSetup = () => {
    if (state.pending) throw new Error("external mutation pending");
    state.blocked = true;
  };
  return { state, hooks, denied, beginSetup };
}

/** Byte/link snapshot, including authoring sources and managed copies, without following links. */
function snapshot(root: string): Record<string, string> {
  const result: Record<string, string> = {};
  const visit = (directory: string, prefix: string) => {
    for (const name of readdirSync(directory).sort()) {
      const path = join(directory, name);
      const key = `${prefix}${name}`;
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) result[key] = `link:${readlinkSync(path)}`;
      else if (stat.isDirectory()) {
        result[`${key}/`] = "directory";
        visit(path, `${key}/`);
      } else result[key] = readFileSync(path).toString("base64");
    }
  };
  visit(root, "");
  return result;
}

async function install(fixture: ReturnType<typeof setup>) {
  await fixture.lifecycle.run({ action: "prepare", source: fixture.source });
  await fixture.lifecycle.run({ action: "activate", plugin: "task-board" });
}

function expectReleasedOnce(state: ReturnType<typeof gate>["state"]) {
  expect(state.pending).toBe(0);
  for (const release of state.releases) expect(release).toHaveBeenCalledTimes(1);
}

describe("PluginLifecycle mutation admission (UNIT)", () => {
  it("inspects the selected copy and its pending apply while publication is blocked", async () => {
    const f = setup();
    await f.lifecycle.run({ action: "prepare", source: f.source });
    const entered = deferred();
    const done = deferred();
    f.host.apply = async (_id, _enabled, publishSelection) => { entered.resolve(); await done.promise; publishSelection(); };
    const activation = f.lifecycle.run({ action: "activate", plugin: "task-board" });
    try {
      await entered.promise;
      const inspected = await Promise.race([
        f.lifecycle.run({ action: "inspect" }),
        new Promise<undefined>(resolve => setImmediate(() => resolve(undefined))),
      ]);
      expect(inspected).toBeDefined();
      expect(pluginLifecycleInspectSchema.parse(inspected)).toMatchObject({
        plugins: [{
          plugin: "task-board",
          enabled: false,
          pending: { version: "1.0.0" },
          applyPending: "The change to Task Board 1.0.0 is approved and still pending. Promi needs an idle window to finish applying it.",
        }],
      });
      expect(f.lifecycle.inspect()[0]?.current).toBeUndefined();
    } finally {
      done.resolve();
      await activation;
    }
    expect(f.lifecycle.inspect()[0]?.applyPending).toBeUndefined();
  });

  it("denies every run/direct mutation before validation, source records or links change; reads need no reservation", async () => {
    const g = gate();
    const f = setup(g.hooks);
    await install(f);
    writePlugin(f.source, "2.0.0");
    await f.lifecycle.run({ action: "prepare", source: f.source });
    const before = snapshot(f.root);
    const ownerCalls = vi.mocked(f.host.owner).mock.calls.length;
    const applyCalls = vi.mocked(f.host.apply).mock.calls.length;
    const releases = g.state.releases.length;
    g.beginSetup();

    const requests: PluginLifecycleRequest[] = [
      { action: "prepare", source: f.source },
      { action: "activate", plugin: "task-board" },
      { action: "rollback", plugin: "task-board" },
      { action: "remove", plugin: "task-board" },
      { action: "restore", plugin: "task-board" },
    ];
    for (const request of requests) await expect(f.lifecycle.run(request)).rejects.toBe(g.denied);
    expect(() => f.lifecycle.prepare(f.source)).toThrow(g.denied);
    await expect(f.lifecycle.activate("task-board")).rejects.toBe(g.denied);
    await expect(f.lifecycle.rollback("task-board")).rejects.toBe(g.denied);
    await expect(f.lifecycle.remove("task-board")).rejects.toBe(g.denied);
    await expect(f.lifecycle.restore("task-board")).rejects.toBe(g.denied);
    expect(g.state.admissions.slice(-10)).toEqual([
      undefined, "task-board", "task-board", "task-board", "task-board",
      undefined, "task-board", "task-board", "task-board", "task-board",
    ]);
    const admitted = g.state.admissions.length;
    expect(f.lifecycle.inspect()[0]?.enabled).toBe(true);
    expect(f.lifecycle.dataRisk("task-board")).toBeUndefined();
    await expect(f.lifecycle.run({ action: "inspect" })).resolves.toMatchObject({ plugins: [{ plugin: "task-board" }] });
    expect(g.state.admissions).toHaveLength(admitted);
    expect(g.state.releases).toHaveLength(releases);
    expect(f.host.owner).toHaveBeenCalledTimes(ownerCalls);
    expect(f.host.apply).toHaveBeenCalledTimes(applyCalls);
    expect(snapshot(f.root)).toEqual(before);
    expectReleasedOnce(g.state);
  });

  it("reserves each mutation once at the queue head and holds it through apply", async () => {
    const g = gate();
    const f = setup(g.hooks);
    await f.lifecycle.run({ action: "prepare", source: f.source });
    const firstEntered = deferred();
    const firstDone = deferred();
    const secondEntered = deferred();
    const secondDone = deferred();
    f.host.apply = vi.fn<PluginLifecycleHost["apply"]>()
      .mockImplementationOnce(async (_id, _enabled, publishSelection) => { publishSelection(); firstEntered.resolve(); await firstDone.promise; })
      .mockImplementationOnce(async (_id, _enabled, publishSelection) => { publishSelection(); secondEntered.resolve(); await secondDone.promise; });
    const admissionCount = g.state.admissions.length;
    const activate = f.lifecycle.run({ action: "activate", plugin: "task-board" });
    const remove = f.lifecycle.run({ action: "remove", plugin: "task-board" });
    try {
      expect(g.state.pending).toBe(0); // Submission does not reserve ahead of the queue.
      expect(g.state.admissions.slice(admissionCount)).toEqual([]);
      await firstEntered.promise;
      expect(g.state.admissions.slice(admissionCount)).toEqual(["task-board"]);
      expect(g.state.pending).toBe(1);
      expect(() => g.beginSetup()).toThrow("external mutation pending");
      const current = realpathSync(join(f.managedPluginsDir, "task-board", "current"));
      expect(realpathSync(join(f.managedPluginsDir, "active", "task-board"))).toBe(current);
      expect(readFileSync(join(current, "plugin.json"), "utf8")).toContain("1.0.0");
      const activationRelease = g.state.releases.at(-1);
      expect(activationRelease).not.toHaveBeenCalled();
      firstDone.resolve();
      await activate;
      await secondEntered.promise;
      expect(activationRelease).toHaveBeenCalledTimes(1);
      expect(g.state.admissions.slice(admissionCount)).toEqual(["task-board", "task-board"]);
      expect(g.state.pending).toBe(1);
      expect(existsSync(join(f.managedPluginsDir, "active", "task-board"))).toBe(false);
      expect(existsSync(join(f.managedPluginsDir, "task-board", "current"))).toBe(true);
      expect(() => g.beginSetup()).toThrow("external mutation pending");
      secondDone.resolve();
      await remove;
      expectReleasedOnce(g.state);
      g.beginSetup();
    } finally {
      firstDone.resolve();
      secondDone.resolve();
      await Promise.allSettled([activate, remove]);
    }
  });

  it("rechecks parsed prepare target after an async queue wait and validation, before publishing a managed copy", async () => {
    const g = gate();
    const f = setup(g.hooks);
    await install(f);
    const entered = deferred();
    const done = deferred();
    f.host.apply = async (_id, _enabled, publishSelection) => { publishSelection(); entered.resolve(); await done.promise; };
    const remove = f.lifecycle.run({ action: "remove", plugin: "task-board" });
    await entered.promise;
    writePlugin(f.source, "2.0.0");
    const before = snapshot(f.root); // Remove has already published its own writes.
    const admittedBeforePrepare = g.state.admissions.length;
    const checkedBeforePrepare = g.state.checks.length;
    const queued = f.lifecycle.run({ action: "prepare", source: f.source });
    const outcome = queued.then(value => ({ value }), error => ({ error }));
    try {
      expect(g.state.admissions).toHaveLength(admittedBeforePrepare);
      expect(g.state.pending).toBe(1); // Only the active remove holds a reservation.
      const validation: { plugin: string; admissions: (string | undefined)[]; pending: number }[] = [];
      f.host.owner = (plugin) => {
        validation.push({ plugin, admissions: g.state.admissions.slice(admittedBeforePrepare), pending: g.state.pending });
        // With the head reservation already held, revoke the discovered target during validation.
        g.state.failedTargets.add(plugin);
        return undefined;
      };
      done.resolve();
      await remove;
      expect(await outcome).toEqual({ error: g.denied });
      expect(validation).toEqual([{ plugin: "task-board", admissions: [undefined], pending: 1 }]);
      expect(g.state.checks.slice(checkedBeforePrepare)).toContain("task-board");
      expect(snapshot(f.root)).toEqual(before);
      expectReleasedOnce(g.state);
    } finally {
      done.resolve();
      await Promise.allSettled([remove, outcome]);
    }
  });

  it("checks activation at durable publication after preparation/validation rather than only at admission or apply", async () => {
    const g = gate();
    const f = setup(g.hooks);
    await install(f);
    writePlugin(f.source, "2.0.0");
    await f.lifecycle.run({ action: "prepare", source: f.source });
    const before = snapshot(f.root);
    const applied = vi.mocked(f.host.apply).mock.calls.length;
    f.host.owner = () => { g.state.stale = true; return undefined; };
    await expect(f.lifecycle.run({ action: "activate", plugin: "task-board" })).rejects.toBe(g.denied);
    expect(snapshot(f.root)).toEqual(before);
    // The host entered its apply boundary, then the selection check blocked its write.
    expect(f.host.apply).toHaveBeenCalledTimes(applied + 1);
    expect(g.state.checks.at(-1)).toBe("task-board");
    expectReleasedOnce(g.state);
  });

  it("checks remove/rollback/restore publication, including direct public calls", async () => {
    const g = gate();
    const f = setup(g.hooks);
    await install(f);
    writePlugin(f.source, "2.0.0");
    await f.lifecycle.run({ action: "prepare", source: f.source });
    await f.lifecycle.activate("task-board");
    const before = snapshot(f.root);
    g.state.stale = true; // reserve accepts, publication refuses
    await expect(f.lifecycle.remove("task-board")).rejects.toBe(g.denied);
    await expect(f.lifecycle.rollback("task-board")).rejects.toBe(g.denied);
    expect(snapshot(f.root)).toEqual(before);
    g.state.stale = false;
    await f.lifecycle.remove("task-board");
    const removed = snapshot(f.root);
    g.state.stale = true;
    await expect(f.lifecycle.restore("task-board")).rejects.toBe(g.denied);
    expect(snapshot(f.root)).toEqual(removed);
    expectReleasedOnce(g.state);
  });

  it("releases once for synchronous validation errors, rejected apply and synchronous host throws, preserving raw errors", async () => {
    const g = gate();
    const f = setup(g.hooks);
    const missing = join(f.root, "missing");
    expect(() => f.lifecycle.prepare(missing)).toThrow("has no plugin.json");
    expectReleasedOnce(g.state);
    await expect(f.lifecycle.run({ action: "prepare", source: missing })).rejects.toThrow("has no plugin.json");
    await expect(f.lifecycle.run({ action: "activate", plugin: "missing-target" })).rejects.toThrow("prepare it first");
    expect(g.state.admissions.at(-1)).toBe("missing-target");
    const validationError = new Error("owner failed");
    f.host.owner = () => { throw validationError; };
    expect(() => f.lifecycle.prepare(f.source)).toThrow(validationError);
    await expect(f.lifecycle.run({ action: "prepare", source: f.source })).rejects.toBe(validationError);
    expectReleasedOnce(g.state);

    f.host.owner = () => undefined;
    f.lifecycle.prepare(f.source);
    const entered = deferred();
    const done = deferred();
    const applyError = new Error("apply failed");
    f.host.apply = async (_id, _enabled, publishSelection) => { publishSelection(); entered.resolve(); await done.promise; };
    const activation = f.lifecycle.activate("task-board");
    const rejected = expect(activation).rejects.toBe(applyError);
    expect(g.state.pending).toBe(1);
    await entered.promise;
    expect(() => g.beginSetup()).toThrow("external mutation pending");
    done.reject(applyError);
    await rejected;
    expectReleasedOnce(g.state);
    expect(f.lifecycle.inspect()[0]).toMatchObject({ enabled: false, pending: { version: "1.0.0" } });
    expect(f.lifecycle.inspect()[0]?.current).toBeUndefined();
    expect(existsSync(join(f.managedPluginsDir, "active", "task-board"))).toBe(false);
    f.host.apply = async (_id, _enabled, publishSelection) => { publishSelection(); };
    await f.lifecycle.run({ action: "activate", plugin: "task-board" });
    f.host.apply = () => { throw applyError; };
    await expect(f.lifecycle.run({ action: "remove", plugin: "task-board" })).rejects.toBe(applyError);
    expectReleasedOnce(g.state);
    f.host.apply = async (_id, _enabled, publishSelection) => { publishSelection(); };
    await f.lifecycle.run({ action: "remove", plugin: "task-board" }); // rejected queue recovers
    expectReleasedOnce(g.state);
  });

  it("keeps hosts without either optional hook compatible", async () => {
    const f = setup();
    const prepared = f.lifecycle.prepare(f.source);
    expect(prepared.status).toBe("pending");
    await f.lifecycle.activate("task-board");
    await f.lifecycle.run({ action: "remove", plugin: "task-board" });
    await f.lifecycle.restore("task-board");
    expect(f.lifecycle.inspect()[0]?.enabled).toBe(true);
    expect(realpathSync(join(f.managedPluginsDir, "active", "task-board")))
      .toBe(realpathSync(join(f.managedPluginsDir, "task-board", "current")));
  });
});
