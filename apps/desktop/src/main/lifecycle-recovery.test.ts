import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createLifecycleSupervisor } from "../../scripts/lifecycle-supervisor.mjs";
import { DependencyInstallError, type SlotDescriptor } from "../../scripts/lifecycle-slots.mjs";

const fence = "recovery-required.json";
const fixtureBuild = (id: string, slot: "A" | "B"): SlotDescriptor => ({
  id, slot, coreEntry: `/unused/${id}/serve.mjs`, rendererOutput: `/unused/${id}/renderer`,
  sourceFingerprint: id, dependenciesFingerprint: "dependencies", dependenciesFingerprintVersion: 4,
  compatibilityFingerprint: "compatible", outputFingerprint: "fixture",
});

async function setup(options: { old?: boolean; standby?: boolean; fenced?: boolean; owner?: boolean; corrupt?: boolean; malformedStatus?: boolean; interruptedRepair?: boolean; drain?: "deadline" | "cancel" | "unbounded"; inspectFailures?: number } = {}) {
  const profileRoot = await mkdtemp(join(tmpdir(), "promi-recovery-matrix-"));
  const root = join(profileRoot, "lifecycle"), repositoryRoot = join(profileRoot, "repository");
  await mkdir(root, { mode: 0o700 });
  await mkdir(repositoryRoot);
  let current = options.old ? fixtureBuild("previous", "A") : null;
  let standby = options.standby ? fixtureBuild("backup", "B") : null;
  let candidate: SlotDescriptor | null = null;
  let build: "good" | "compile" | "dependency" = "good";
  let count = 0;
  let corrupt = options.corrupt ?? false;
  const starts: string[] = [];
  const drainEvents: string[] = [];
  let captured = false;
  let inspectFailures = options.inspectFailures ?? 0;
  // Whether the supervisor still advertised a connection when it announced each "stopping" phase.
  const stoppingAdvertised: boolean[] = [];
  let supervisor: { connection(): unknown } | undefined;
  const failStart = new Set<string>();
  let exitActive: (() => void) | undefined;
  if (options.interruptedRepair) await mkdir(join(root, "recovery-repair"), { mode: 0o700 });
  if (options.fenced) await writeFile(join(root, fence), '{"recoveryRequired":true}');
  if (options.owner) {
    await mkdir(join(profileRoot, "core.lock"), { mode: 0o700 });
    await writeFile(join(profileRoot, "core.lock/owner.json"), JSON.stringify({ version: 1, pid: process.pid, token: "scratch" }));
    const id = "a".repeat(64);
    const registry = join(profileRoot, "runtime/instances");
    await mkdir(registry, { recursive: true, mode: 0o700 });
    await writeFile(join(registry, `${id}.json`), JSON.stringify({ schemaVersion: 1, instanceId: id, state: "running",
      process: { pid: process.pid, ownerToken: "must-not-leak" }, identity: { mode: "production", surface: "web" } }));
  }
  if (options.corrupt) {
    await mkdir(join(root, "slots"), { mode: 0o700 });
    await writeFile(join(root, "slots/current.json"), "corrupt pointer");
  }
  if (options.malformedStatus) await writeFile(join(root, "status.json"), "malformed status");
  const owner = await createLifecycleSupervisor({
    root, profileRoot, repositoryRoot, drainGraceMs: options.drain === "deadline" ? 30 : undefined,
    onState(state) { if (state.job?.phase === "stopping") stoppingAdvertised.push(Boolean(supervisor?.connection())); },
    async openApplicationSlots(path) {
      if (corrupt) {
        // The first path is unreadable. A real quarantine removes that path.
        const original = await readFile(join(path, "current.json"), "utf8").catch(() => undefined);
        if (original) throw new Error("Invalid slot pointer");
        corrupt = false;
      }
      return {
        state: () => ({ current, standby, candidate, building: false }),
        current: async () => current,
        standby: async () => standby,
        async buildCandidate({ onLog, onPhase } = {}) {
          standby = null;
          onPhase?.("installing");
          if (build === "dependency") throw new DependencyInstallError();
          onPhase?.("building");
          if (build === "compile") {
            onLog?.("src/main.ts:3:2 - error TS2304: missing name\nBearer ", "stderr");
            onLog?.("never-expose-this-value\n", "stderr");
            for (let i = 0; i < 66; i++) onLog?.(`diagnostic ${i} Cookie: test=hidden\n`, "stderr");
            onLog?.("URL https://user:secret@example.org/?token=hidden\nBearer ", "stderr");
            onLog?.("credential-split-across-chunks\n", "stderr");
            throw new Error("Compilation failed");
          }
          candidate = fixtureBuild(`build-${++count}`, current?.slot === "A" ? "B" : "A");
          return candidate;
        },
        async publish(selected) { standby = current; current = selected; candidate = null; return selected; },
        async discardCandidate() { candidate = null; },
        async close() {},
      };
    },
    spawnApplication(entry, _cwd, launch) {
      const [, , id] = entry.split("/");
      const generation = id ?? "missing";
      const connection = { httpOrigin: "http://127.0.0.1:1", webSocketUrl: "ws://127.0.0.1:1/pi", token: "private", serverId: generation };
      if (!launch.isolatedProfile) starts.push(generation);
      let live = true, paused = true;
      const exit = () => {
        if (!live) return;
        live = false;
        launch.onExit?.({ code: 9, signal: null });
      };
      if (!launch.isolatedProfile) exitActive = exit;
      return {
        pid: process.pid, get connection() { return live ? connection : undefined; },
        ready: Promise.resolve(connection),
        async health() { if (!launch.isolatedProfile && failStart.delete(generation)) throw new Error("Health check failed"); },
        async drain(next, request) {
          if (request?.inspect && inspectFailures > 0) { inspectFailures--; throw new Error("Connection reset"); }
          if (request?.inspect && options.drain) return { paused, active: 0, gracefulInterrupt: true };
          if (request?.notice) { captured = true; drainEvents.push("warn"); }
          if (request?.interrupt) drainEvents.push("interrupt");
          if (next === false && captured) drainEvents.push("resume");
          return { paused: paused = next ?? paused, active: captured && !request?.interrupt ? 1 : 0 };
        },
        async stop(options) { if (options?.forceAfterMs) drainEvents.push("force-stop"); exit(); },
      };
    },
  });
  supervisor = owner;
  return {
    owner, root, profileRoot, starts, drainEvents, failStart, stoppingAdvertised, crash: () => exitActive?.(),
    busy: () => { captured = true; },
    buildAs: (mode: typeof build) => { build = mode; },
    async choose(action: "restart" | "rebuild" | "rollback") {
      const { generation } = owner.inspect();
      const prepared = owner.prepare({ action, expectedGeneration: generation });
      const receipt = owner.confirm({ confirmation: prepared.confirmation, requestId: `request-${prepared.confirmation}` });
      expect(owner.inspect().availableActions).toEqual([]);
      await expect.poll(() => owner.inspect().availableActions.length).toBeGreaterThan(0);
      return { receipt, status: owner.inspect() };
    },
    async close() { await owner.close(); await rm(profileRoot, { recursive: true, force: true }); },
  };
}

it.each([
  ["first launch", {}, "none", ["rebuild"], "rebuild", "build-1"],
  ["running restart", { old: true, standby: true }, "initialize", ["restart", "rebuild", "rollback"], "restart", "previous"],
  ["running rebuild", { old: true, standby: true }, "initialize", ["restart", "rebuild", "rollback"], "rebuild", "build-1"],
  ["compatible rollback", { old: true, standby: true }, "initialize", ["restart", "rebuild", "rollback"], "rollback", "backup"],
  ["crashed application", { old: true }, "crash", ["restart", "rebuild"], "restart", "previous"],
  ["startup fence", { old: true, fenced: true }, "initialize", ["rebuild"], "rebuild", "build-1"],
  ["unreadable builds", { corrupt: true }, "initialize", ["rebuild"], "rebuild", "build-1"],
  ["interrupted repair", { old: true, interruptedRepair: true }, "initialize", ["rebuild"], "rebuild", "build-1"],
  ["unreadable supervisor status", { malformedStatus: true }, "initialize", ["rebuild"], "rebuild", "build-1"],
] as const)("%s exposes executable recovery", async (_state, options, before, actions, choice, expected) => {
  const f = await setup(options);
  try {
    if (before !== "none") await f.owner.initialize();
    if (before === "crash") f.crash();
    expect(f.owner.inspect().availableActions).toEqual(actions);
    const { status } = await f.choose(choice);
    expect(status).toMatchObject({ applicationState: "running", generation: expected, recoveryRequired: false, job: { phase: "succeeded" } });
    if ("corrupt" in options) expect((await readdir(f.root)).some(name => name.startsWith("slots.recovery-"))).toBe(true);
    if ("malformedStatus" in options) expect((await readdir(f.root)).some(name => name.startsWith("status.json.recovery-"))).toBe(true);
    expect(await readdir(f.root)).not.toContain("recovery-repair");
  } finally { await f.close(); }
});

it("reports the live owner, makes retry executable, and preserves all files and processes until the owner leaves", async () => {
  const f = await setup({ old: true, owner: true });
  try {
    await f.owner.initialize();
    expect(f.owner.inspect()).toMatchObject({ availableActions: ["rebuild"], profileOwner: {
      pid: process.pid, runtime: { instanceId: "a".repeat(64), mode: "production", surface: "web" },
    } });
    expect(JSON.stringify(f.owner.diagnostics())).not.toContain("must-not-leak");
    expect((await f.choose("rebuild")).status.job?.failureKind).toBe("profile_in_use");
    expect(f.starts).toEqual([]);
    await rm(join(f.profileRoot, "core.lock"), { recursive: true });
    expect((await f.choose("rebuild")).status).toMatchObject({ applicationState: "running", profileOwner: null });
  } finally { await f.close(); }
});

it.each([true, false])("fresh compile failure only boots a known good previous build without a pre-existing fence (%s)", async fenced => {
  const f = await setup({ old: true, fenced });
  try {
    f.buildAs("compile");
    await f.owner.initialize({ rebuild: true });
    const status = f.owner.inspect();
    expect(status).toMatchObject({ runningPreviousVersion: !fenced, recoveryRequired: fenced,
      applicationState: fenced ? "stopped" : "running", job: { phase: "failed", failureKind: "build", summary: expect.stringContaining("TS2304") },
    });
    expect(f.starts).toEqual(fenced ? [] : ["previous"]);
    expect(status.job?.logTail?.length).toBe(60);
    expect(JSON.stringify(status)).not.toMatch(/never-expose|test=hidden|user:secret|token=hidden|credential-split-across-chunks/);
    if (fenced) await expect(readFile(join(f.root, fence), "utf8")).resolves.toContain("recoveryRequired");
    f.buildAs("good");
    expect((await f.choose("rebuild")).status).toMatchObject({ recoveryRequired: false, runningPreviousVersion: false, applicationState: "running" });
  } finally { await f.close(); }
});

it("keeps rebuild executable after a first install failure and keeps fenced recovery on the human transport", async () => {
  const f = await setup({ fenced: true });
  try {
    expect(() => f.owner.prepare({ action: "rebuild", expectedGeneration: null }, { privateControl: true })).toThrow();
    f.buildAs("dependency");
    expect((await f.choose("rebuild")).status).toMatchObject({ applicationState: "stopped", availableActions: ["rebuild"],
      recoveryRequired: true, job: { failureKind: "dependencies", logTail: expect.any(Array) } });
    f.buildAs("good");
    expect((await f.choose("rebuild")).status.applicationState).toBe("running");
  } finally { await f.close(); }
});

it.each([true, false])("shuts down without clearing recovery when status persistence fails (before close: %s)", async failBeforeClose => {
  const f = await setup({ old: true });
  const statusPath = join(f.root, "status.json");
  try {
    await f.owner.initialize();
    const restart = f.owner.prepare({ action: "restart", expectedGeneration: f.owner.status().generation });
    await rm(statusPath);
    await mkdir(statusPath);
    if (failBeforeClose) {
      const input = { confirmation: restart.confirmation, requestId: "failed-ack" };
      expect(() => f.owner.confirm(input)).toThrow();
      expect(() => f.owner.confirm(input)).toThrow("Application lifecycle state changed");
      expect(f.owner.inspect()).toMatchObject({ recoveryRequired: true, availableActions: ["rebuild"] });
      expect(f.owner.connection()?.serverId).toBe("previous");
    }
    expect(f.owner.diagnostics().applicationPid).not.toBeNull();
    await f.owner.close();
    expect(f.owner.diagnostics().applicationPid).toBeNull();
    expect(f.starts).toEqual(["previous"]);
    expect(JSON.parse(await readFile(join(f.root, fence), "utf8"))).toEqual({ recoveryRequired: true });
  } finally { await f.close(); }
});

it("boots the compatible previous generation after a replacement startup failure", async () => {
  const f = await setup({ old: true });
  try {
    f.failStart.add("build-1");
    await f.owner.initialize({ rebuild: true });
    expect(f.starts).toEqual(["build-1", "previous"]);
    expect(f.owner.inspect()).toMatchObject({ applicationState: "running", generation: "previous", recoveryRequired: false,
      job: { phase: "failed", failureKind: "start" } });
  } finally { await f.close(); }
});


it.each(["deadline", "cancel"] as const)("uses the confirmed bounded drain policy: %s", async drain => {
  const f = await setup({ old: true, drain });
  try {
    await f.owner.initialize();
    expect(f.owner.inspect().boundedDrainAvailable).toBe(true);
    const prepared = f.owner.prepare({ action: "restart", expectedGeneration: f.owner.status().generation, interruptAfterGrace: true });
    expect(prepared.interruptAfterGrace).toBe(true);
    const receipt = f.owner.confirm({ confirmation: prepared.confirmation, requestId: drain });
    if (drain === "cancel") {
      await expect.poll(() => f.drainEvents).toContain("warn");
      expect(f.owner.inspect().drainDeadline).toBeGreaterThan(Date.now());
      f.owner.cancel({ jobId: receipt.job!.id });
      await expect.poll(() => f.owner.status().job?.phase).toBe("cancelled");
      expect(f.drainEvents).toEqual(["warn", "resume"]);
    } else {
      await expect.poll(() => f.owner.status().job?.phase).toBe("succeeded");
      expect(f.drainEvents.slice(0, 3)).toEqual(["warn", "interrupt", "force-stop"]);
      expect(f.stoppingAdvertised.length).toBeGreaterThan(0);
      expect(f.stoppingAdvertised).not.toContain(true);
    }
  } finally { await f.close(); }
});

it("retries a failed capability probe so an unbounded Stop work now still marks interrupted work", async () => {
  const f = await setup({ old: true, drain: "unbounded", inspectFailures: 1 });
  try {
    await f.owner.initialize();
    expect(f.owner.inspect().boundedDrainAvailable).toBeUndefined();
    await expect.poll(() => f.owner.inspect().boundedDrainAvailable).toBe(true);
    f.busy();
    const prepared = f.owner.prepare({ action: "restart", expectedGeneration: f.owner.status().generation });
    const receipt = f.owner.confirm({ confirmation: prepared.confirmation, requestId: "unbounded" });
    expect(f.owner.status().job?.phase).toBe("draining");
    expect(f.owner.connection()).toBeDefined();
    f.owner.interrupt({ jobId: receipt.job!.id });
    await expect.poll(() => f.owner.status().job?.phase).toBe("succeeded");
    expect(f.drainEvents.slice(0, 2)).toEqual(["interrupt", "force-stop"]);
    expect(f.stoppingAdvertised.length).toBeGreaterThan(0);
    expect(f.stoppingAdvertised).not.toContain(true);
  } finally { await f.close(); }
});
