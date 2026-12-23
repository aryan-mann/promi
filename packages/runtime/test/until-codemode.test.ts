// UNRUN. Requires materialize.mjs + parent adoption of BOTH native package diffs first.
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createModels } from "@earendil-works/pi-ai/models";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { defineExtension, defineTool, defineTask, NestedCallDoc, ToolTask, MemoryStorage, type Harness, type SetTimer, type TaskId } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { bool, obj, str } from "@earendil-works/pi-schema";
import { describe, expect, it } from "vitest";
import { PromiRuntime } from "../src/runtime";
// Adopt the schedules cleanup recipe before running the expired-active-VM test.
import { createSchedules, parseCheckResult, type Schedule } from "../src/schedules";
import { createUntilCodemode, resolveUntilOwner, unattendedDecision } from "../src/until-codemode";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
// Exercise the actual installed maintained helper, not the worker artifact.
const { boundedMachineResult } = await import(new URL("machine.js", pathToFileURL(createRequire(import.meta.url).resolve("@earendil-works/pi-durable/codemode"))).href);

class Clock {
  time = 1700000000000;
  timers = new Set<{ at: number; run: () => void }>();
  now = () => this.time;
  setTimer: SetTimer = (run, delay) => { const item = { at: this.time + delay, run }; this.timers.add(item); return () => { this.timers.delete(item); }; };
  advance(ms: number) { this.time += ms; for (const timer of [...this.timers]) if (timer.at <= this.time) { this.timers.delete(timer); timer.run(); } }
}
const SECRET = "native-result-secret-7823";
const PRINT = "discard-this-print-9372";
const request = (clock: Clock, code: string): Schedule => ({
  kind: "until", requestId: "check", title: "Local observation", reminder: "Review the result", at: clock.now() + 1000,
  everyMs: 300000, timeoutMs: 60000, maxChecks: 1, check: "native", version: "machine-test-v1", args: code,
});
function redact(value: import("@earendil-works/chord/json").JsonValue): import("@earendil-works/chord/json").JsonValue {
  if (typeof value === "string") return value.replaceAll(SECRET, "[redacted]");
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key.replaceAll(SECRET, "[redacted]"), redact(item)]));
  return value;
}
async function open(storage: Parameters<typeof Harness.open>[0], clock: Clock, hold = false) {
  let observations = 0, gates = 0;
  let entered!: () => void;
  const atGate = new Promise<void>((resolve) => { entered = resolve; });
  const until = createUntilCodemode({
    version: "machine-test-v1", tools: ["observe", "gate"],
    assertSource(code) { if (code.includes(SECRET)) throw new Error("Private source rejected"); },
    async assertArguments(_name, args) { if (JSON.stringify(args).includes(SECRET)) throw new Error("Private arguments rejected"); },
    async sanitizeMachine(value) { return parseCheckResult(redact(value)); },
    async sanitizeToolResult(value) {
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid tool result");
      return { output: [], isError: value.isError === true,
        ...(value.structuredOutput === undefined ? {} : { structuredOutput: redact(value.structuredOutput) }),
        diagnostics: value.isError === true ? [{ severity: "error", message: "Restricted tool failed" }] : [] };
    },
  });
  const observe = defineTool({ name: "observe", description: "Audited local observation", replay: "safe", parameters: obj({}),
    structuredOutputSchema: obj({ ready: bool(), secret: str() }),
    async execute(_args, api, ctx) {
      observations++;
      api.output(SECRET); api.diagnostic({ severity: "info", message: SECRET }); await api.details({ secret: SECRET }, ctx);
      return { output: [{ type: "text", text: SECRET }], structuredOutput: { ready: true, secret: SECRET }, details: { secret: SECRET } };
    },
  });
  const gate = defineTool({ name: "gate", description: "Audited cancellation-aware gate", replay: "safe", parameters: obj({}),
    structuredOutputSchema: bool(),
    async execute(_args, _api, ctx) {
      gates++; entered();
      if (hold) await new Promise<void>((_resolve, reject) => {
        const abort = () => reject(new Error("stopped"));
        ctx.abortSignal?.addEventListener("abort", abort, { once: true }); if (ctx.abortSignal?.aborted) abort();
      });
      return { output: [], structuredOutput: true };
    },
  });
  const schedules = createSchedules({ checks: { native: until.check } });
  let runtime: PromiRuntime;
  runtime = await PromiRuntime.open(storage, {
    extensions: [until.extension, defineExtension({ name: "test.observers", tools: [observe, gate] }), schedules.extension],
    models: createModels(), now: clock.now, setTimer: clock.setTimer,
    settings: { compaction: { enabled: false }, retry: { maxRetries: 0 } },
    policy: async (call, _conversation, ctx, _phase, taskId) => {
      const attendance = await resolveUntilOwner(runtime.engine, taskId, ctx);
      const root = call.name === "codemode_check" && await until.isIndexedRootCall(taskId, ctx);
      const decision = root ? "unattended" : unattendedDecision(attendance, call.name, new Set(["observe", "gate"]));
      return { kind: decision === "deny" ? "deny" : "allow", revision: "machine-test-v1" };
    },
  });
  runtime.bindLifecycle(schedules); runtime.bindLifecycle(until);
  return { runtime, until, schedules, atGate, observations: () => observations, gates: () => gates,
    async start(code: string) {
      const owner = await runtime.create("owner");
      const id = await schedules.schedule(owner.id, request(clock, until.prepare(code)));
      await expect.poll(async () => (await runtime.engine.inspect(context)).tasks.find((task) => task.record.id === id)?.state.kind).toBe("sleeping");
      clock.advance(1000); return { owner, id };
    },
    async close() { await runtime.close(); await until.close(); },
  };
}
async function completed(host: Awaited<ReturnType<typeof open>>, id: TaskId, owner: import("@earendil-works/pi-durable").ConversationId) {
  await host.runtime.engine.waitForTask(id, context);
  return (await host.schedules.list(owner))[0]?.last?.result;
}
async function noSecrets(directory: string) {
  for (const file of await readdir(directory)) {
    const bytes = await readFile(join(directory, file));
    expect(bytes.includes(Buffer.from(SECRET)), file).toBe(false);
    expect(bytes.includes(Buffer.from(PRINT)), file).toBe(false);
  }
}

describe("restricted machine native pipeline (UNRUN)", () => {
  it("returns a typed boolean, not parsed codemode prose, with no model or fabricated transcript", async () => {
    const clock = new Clock(), host = await open(new MemoryStorage(), clock);
    try {
      const { owner, id } = await host.start("return (await tools.observe({})).ready;");
      expect(await completed(host, id, owner.id)).toMatchObject({ status: "matched", checks: 1 });
      expect(host.observations()).toBe(1);
      // No model is configured. The scheduler's real wake may fail generation; it is not a fake assistant.
      const entries = (await owner.entries({}, 100, undefined, context)).items;
      expect(entries.some((entry) => entry.kind === "pi.assistant")).toBe(false);
    } finally { await host.close(); }
  });

  it("sanitizes nested complete results before SQLite/live persistence; discards print and store", async () => {
    const dir = await mkdtemp(join(tmpdir(), "until-machine-secret-")), clock = new Clock();
    const host = await open(await openNodeSqliteStorage(join(dir, "native.sqlite")), clock);
    try {
      // The discarded marker itself must not appear literally in durable source.
      const chars = [...PRINT].map((char) => char.charCodeAt(0)).join(",");
      const { owner, id } = await host.start(`const r = await tools.observe({}); text(String.fromCharCode(${chars})); console.log(r.secret); store("discarded", r); return {progress:Number(r.ready),note:r.secret};`);
      expect(await completed(host, id, owner.id)).toMatchObject({ status: "matched", note: "[redacted]" });
      await host.close(); await noSecrets(dir);
    } finally { await host.close(); await rm(dir, { recursive: true, force: true }); }
  });

  it("replays actual SQLite close/reopen with a completed nested result and a live VM", async () => {
    const dir = await mkdtemp(join(tmpdir(), "until-machine-replay-")), file = join(dir, "native.sqlite"), clock = new Clock();
    const first = await open(await openNodeSqliteStorage(file), clock, true);
    try {
      const { owner, id } = await first.start("const r=await tools.observe({}); await tools.gate({}); return {progress:Number(r.ready),note:r.secret};");
      await first.atGate; expect(first.observations()).toBe(1); await first.close();
      await noSecrets(dir);
      const second = await open(await openNodeSqliteStorage(file), clock);
      try {
        second.runtime.resume();
        expect(await completed(second, id, owner.id)).toMatchObject({ status: "matched", note: "[redacted]" });
        expect(second.observations()).toBe(0); // stored sanitized native child result, not a second observation
        expect(second.gates()).toBe(1); // unfinished safe child uses its genuine replay policy
      } finally { await second.close(); }
    } finally { await first.close(); await rm(dir, { recursive: true, force: true }); }
  });

  it("has no model helpers and cannot nest codemode, scheduling, dialog or unapproved tools", async () => {
    for (const code of ["return typeof models !== 'undefined';", "await tools.codemode({code:'return true'}); return true;",
      "await tools.codemode_check({code:'return true'}); return true;", "await tools.schedule_until({}); return true;",
      "await tools.ui({}); return true;", "await tools.unapproved({}); return true;"]) {
      const clock = new Clock(), host = await open(new MemoryStorage(), clock);
      try {
        const { owner, id } = await host.start(code);
        const result = await completed(host, id, owner.id);
        expect(result?.status).not.toBe("matched"); expect(host.observations()).toBe(0);
      } finally { await host.close(); }
    }
  });

  it("explicit cancellation aborts and joins native VM/tool children", async () => {
    const clock = new Clock(), host = await open(new MemoryStorage(), clock, true);
    try {
      const { owner, id } = await host.start("await tools.gate({}); return true;"); await host.atGate;
      await host.schedules.cancel(owner.id, "check");
      expect((await host.runtime.engine.waitForTask(id, context)).state.outcome.status).toBe("aborted");
      expect((await host.runtime.engine.inspect(context)).tasks).toEqual([]);
    } finally { await host.close(); }
  });

  it("the persisted parent sleeper stops and joins a genuinely spinning native worker", async () => {
    const clock = new Clock(), host = await open(new MemoryStorage(), clock);
    try {
      const { owner, id } = await host.start("await tools.observe({}); for (;;) {};");
      await expect.poll(() => host.observations()).toBe(1);
      clock.advance(60001);
      expect(await completed(host, id, owner.id)).toMatchObject({ status: "check_failed", note: "Check deadline exceeded" });
      // runtime.close and until.close must not leave an outstanding VM exit receipt.
    } finally { await host.close(); }
  });

  it("expired persisted parent deadline aborts a live recovered VM, without renewing 60 seconds", async () => {
    const dir = await mkdtemp(join(tmpdir(), "until-machine-expired-")), file = join(dir, "native.sqlite"), clock = new Clock();
    const first = await open(await openNodeSqliteStorage(file), clock, true);
    try {
      const { owner, id } = await first.start("await tools.gate({}); return true;"); await first.atGate; await first.close(); clock.advance(60001);
      const second = await open(await openNodeSqliteStorage(file), clock);
      try {
        second.runtime.resume();
        expect(await completed(second, id, owner.id)).toMatchObject({ status: "check_failed", note: "Check deadline exceeded" });
        expect(second.gates()).toBe(0);
      } finally { await second.close(); }
    } finally { await first.close(); await rm(dir, { recursive: true, force: true }); }
  });

  it("does not authorize an ordinary native task merely because it binds a valid nested ToolTask", async () => {
    const clock = new Clock(), host = await open(new MemoryStorage(), clock);
    const Parent = defineTask<null, { phase: "start" } | { phase: "done" }, { error: boolean }>({
      name: "test.ordinary-native-parent", version: 1, initial: () => ({ phase: "start" }),
      phases: {
        start: (_task, runtime, ctx) => runtime.commit(async (tx) => {
          const index = await tx.doc(NestedCallDoc, runtime.taskId, "probe", null);
          const child = await tx.createTask(ToolTask, {
            kind: "nested", restricted: 1, parent: runtime.taskId, parentCallId: "pretend-until", key: "probe", progress: false,
            call: { type: "toolCall", id: "pretend-until/probe", name: "codemode_check", arguments: { code: "return (await tools.observe({})).ready;" } },
          }, { ownership: { kind: "task", taskId: runtime.taskId } });
          index.taskId = child;
          return { status: "waiting", checkpoint: { phase: "done" }, on: [child], policy: "allSettled" };
        }, ctx),
        done: async (_task, runtime, ctx) => {
          const result = (await runtime.snapshot(NestedCallDoc, runtime.taskId, "probe", ctx))?.result;
          if (!result) throw new Error("Missing actual nested result");
          await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: { error: result.isError } } }), ctx);
        },
      },
      abort: (_task, runtime, ctx) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
    });
    try {
      host.runtime.install(defineExtension({ name: "test.ordinary-parent", tasks: [Parent] }));
      const owner = await host.runtime.create("ordinary-owner");
      const id = await owner.commit((tx) => tx.createTask(Parent, null, { ownership: { kind: "conversation" } }), context);
      const result = (await host.runtime.engine.waitForTask(id, context)).state.outcome;
      expect(result.status).toBe("completed");
      if (result.status === "completed") expect(result.result).toEqual({ error: true });
      expect(host.observations()).toBe(0);
    } finally { await host.close(); }
  });

  it("preserves the 60000-character preparation contract, including multibyte source", async () => {
    const host = await open(new MemoryStorage(), new Clock());
    try {
      const tail = "\nreturn false;";
      const code = "//" + "é".repeat(60000 - 2 - tail.length) + tail;
      expect(code.length).toBe(60000);
      expect(host.until.prepare(code)).toBe(code);
      expect(() => host.until.prepare(code + " ")).toThrow("Invalid private check source");
    } finally { await host.close(); }
  });

  it("rejects private source before durable schedule admission", async () => {
    const clock = new Clock(), host = await open(new MemoryStorage(), clock);
    try { expect(() => host.until.prepare(`return '${SECRET}';`)).toThrow("Private source"); }
    finally { await host.close(); }
  });
});

describe("bounded machine contract, not integration evidence (UNRUN)", () => {
  it("requires exact JSON shape and UTF-8 byte bound", () => {
    expect(boundedMachineResult({ progress: 0.4, note: "Waiting" })).toEqual({ progress: 0.4, note: "Waiting" });
    for (const value of [null, NaN, -0.1, 1.1, { done: true }, { progress: 1, extra: 1 }, { progress: 1, note: "é".repeat(5000) }]) expect(() => boundedMachineResult(value)).toThrow();
    expect(() => boundedMachineResult({ get progress() { throw new Error("accessor executed"); } })).toThrow("JSON");
  });
  it("fails closed at discovery if required host sanitizer is missing", () => {
    // @ts-expect-error Negative public contract test; no fabricated interpreter or runtime collaborator.
    expect(() => createUntilCodemode({ version: "v1", tools: [] })).toThrow("Required until host policy");
  });
});
