import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createModels } from "@earendil-works/pi-ai/models";
import type { JsonValue } from "@earendil-works/chord/json";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { defineExtension, defineTool, type SetTimer, type Storage, type TaskId } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { describe, expect, it } from "vitest";
import { PromiRuntime } from "../src/runtime";
import { createSchedules, type Schedule } from "../src/schedules";
import { createUntilCodemode, resolveUntilOwner, unattendedDecision, UntilMachineIdentity } from "../src/until-codemode";
import { exportUntilStorage } from "./until-storage-export";

const SECRET = "until-private-argument-or-output-927618";
const encodedSecret = `String.fromCharCode(${[...SECRET].map(c => c.charCodeAt(0)).join(",")})`;
function clean(value: JsonValue): JsonValue {
  if (typeof value === "string") return value.replaceAll(SECRET, "[clean]");
  if (Array.isArray(value)) return value.map(clean);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key.replaceAll(SECRET, "[clean]"), clean(item)]));
  return value;
}
function deferred() { let resolve!: () => void; const promise = new Promise<void>(yes => { resolve = yes; }); return { promise, resolve }; }
class Clock {
  time = 1700000000000;
  timers = new Set<{ at: number; run: () => void }>();
  now = () => this.time;
  setTimer: SetTimer = (run, delay) => { const t = { at: this.time + delay, run }; this.timers.add(t); return () => { this.timers.delete(t); }; };
  advance(ms: number) { this.time += ms; for (const t of [...this.timers]) if (t.at <= this.time) { this.timers.delete(t); t.run(); } }
}
type Options = { version?: string; hold?: boolean; revision?: string; deny?: boolean; missingBoundary?: boolean; rejectingArguments?: () => Promise<void> };
async function open(storage: Storage, clock: Clock, options: Options = {}) {
  const entered = deferred(); let calls = 0, plainCalls = 0, argumentChecks = 0, policyExecutions = 0;
  const workers: { receipt: Promise<void>; exited: boolean }[] = [];
  const audited = new Set(["plain", "argument", "gate"]);
  const until = createUntilCodemode({ version: options.version ?? "acceptance-v1", tools: [...audited],
    onWorkerStarted(receipt) { const item = { receipt, exited: false }; workers.push(item); void receipt.then(() => { item.exited = true; }); },
    assertSource(code) { if (code.includes(SECRET)) throw new Error("reject"); },
    async assertArguments(_name, args) {
      argumentChecks++;
      if (JSON.stringify(args).includes(SECRET)) {
        await options.rejectingArguments?.();
        throw new Error("Private arguments rejected");
      }
    },
    async sanitizeMachine(value) { return value; },
    async sanitizeToolResult(result) {
      // Preserve schema-less text output, not only structuredOutput. Never retain details/usage.
      if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("Invalid result");
      return { output: Array.isArray(result.output) ? result.output.map(item => {
        if (!item || typeof item !== "object" || Array.isArray(item) || item.type !== "text" || typeof item.text !== "string") throw new Error("Unexpected output");
        return { type: "text" as const, text: item.text.replaceAll(SECRET, "[clean]") };
      }) : [], isError: result.isError === true,
      ...(result.structuredOutput === undefined ? {} : { structuredOutput: clean(result.structuredOutput) }), diagnostics: [] };
    },
  });
  const plain = defineTool({ name: "plain", description: "Audited schema-less adapter", replay: "safe",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    async execute() { calls++; plainCalls++; return { output: [{ type: "text", text: SECRET }] }; } });
  const argument = defineTool({ name: "argument", description: "Audited arguments adapter", replay: "safe",
    parameters: { type: "object", properties: { value: { type: "string" } }, required: ["value"], additionalProperties: false },
    async execute() { calls++; return { output: [{ type: "text", text: "unexpected admission" }] }; } });
  const gate = defineTool({ name: "gate", description: "Audited unfinished replay", replay: "safe",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    async execute(_args, _api, context) {
      calls++; entered.resolve();
      if (options.hold) await new Promise<void>((_resolve, reject) => {
        const abort = () => reject(new Error("stopped"));
        context.abortSignal?.addEventListener("abort", abort, { once: true }); if (context.abortSignal?.aborted) abort();
      });
      return { output: [{ type: "text", text: "ready" }] };
    } });
  const schedules = createSchedules({ checks: { native: until.check } });
  let runtime: PromiRuntime;
  runtime = await PromiRuntime.open(storage, {
    extensions: [until.extension, defineExtension({ name: "acceptance.adapters", tools: [plain, argument, gate] }), schedules.extension],
    models: createModels(), now: clock.now, setTimer: clock.setTimer,
    settings: { compaction: { enabled: false }, retry: { maxRetries: 0 } },
    policy: async (call, _conversation, context, phase, taskId) => {
      if (phase === "execution") policyExecutions++;
      const attendance = await resolveUntilOwner(runtime.engine, taskId, context);
      const root = call.name === "codemode_check" && await until.isIndexedRootCall(taskId, context);
      const allow = !options.deny && (root || unattendedDecision(attendance, call.name, audited) === "unattended");
      return { kind: allow ? "allow" : "deny", revision: options.revision ?? "policy-v1" };
    },
  });
  runtime.bindLifecycle(schedules); if (!options.missingBoundary) runtime.bindLifecycle(until);
  return { runtime, until, schedules, entered: entered.promise, workers,
    counts: () => ({ calls, plainCalls, argumentChecks, policyExecutions }),
    async start(code: string) {
      const owner = await runtime.create("acceptance-owner");
      const spec: Schedule = { kind: "until", requestId: "check", title: "Local check", reminder: "Review", at: clock.now() + 1000,
        everyMs: 300000, timeoutMs: 60000, maxChecks: 1, check: "native", version: "acceptance-v1", args: until.prepare(code) };
      const id = await schedules.schedule(owner.id, spec);
      await expect.poll(async () => (await runtime.engine.inspect(ctx)).tasks.find(t => t.record.id === id)?.state.kind).toBe("sleeping");
      clock.advance(1000); return { owner, id };
    },
    async result(id: TaskId, owner: Parameters<typeof schedules.list>[0]) {
      await runtime.engine.waitForTask(id, ctx); return (await schedules.list(owner))[0]?.last?.result;
    },
    async close() { await runtime.close(); await until.close(); },
  };
}
async function privateStorage(storage: Storage, dir: string) {
  const logical = await exportUntilStorage(storage);
  expect(JSON.stringify(logical)).not.toContain(SECRET);
  // Scan while DB is OPEN too: WAL may be removed/checkpointed by close().
  for (const file of await readdir(dir)) expect((await readFile(join(dir, file))).includes(Buffer.from(SECRET)), file).toBe(false);
  return logical;
}

// Real SQLite + native scheduler/permissions/QuickJS, no provider configured.
// Kernel integration evidence, NOT authenticated product/full-service acceptance.
describe("additional native until acceptance (UNRUN)", () => {
  it("maps schema-less SANITIZED output into the VM and reconstructs the real persisted journal", async () => {
    const dir = await mkdtemp(join(tmpdir(), "until-output-")), clock = new Clock();
    const storage = await openNodeSqliteStorage(join(dir, "native.sqlite"));
    const host = await open(storage, clock, { hold: true });
    try {
      const { owner, id } = await host.start("const s=await tools.plain({}); await tools.gate({}); return {progress:s==='[clean]'?1:0,note:s};");
      await host.entered;
      const logical = await privateStorage(storage, dir);
      expect(JSON.stringify(logical.documents)).toContain("[clean]");
      await host.close();
      const reopenedStorage = await openNodeSqliteStorage(join(dir, "native.sqlite"));
      const second = await open(reopenedStorage, clock);
      try {
        await privateStorage(reopenedStorage, dir); second.runtime.resume();
        expect(await second.result(id, owner.id)).toMatchObject({ status: "matched", note: "[clean]" });
        expect(second.counts().calls).toBe(1); // gate only; plain result comes from native journal
        await privateStorage(reopenedStorage, dir);
      } finally { await second.close(); }
    } finally { await host.close(); await rm(dir, { recursive: true, force: true }); }
  }, 30_000);

  it("rejects synthesized secret arguments before input/index/journal persistence", async () => {
    const dir = await mkdtemp(join(tmpdir(), "until-arguments-")), clock = new Clock();
    const rejecting = deferred(), release = deferred();
    const storage = await openNodeSqliteStorage(join(dir, "native.sqlite")), host = await open(storage, clock, {
      rejectingArguments: async () => { rejecting.resolve(); await release.promise; },
    });
    try {
      const { owner, id } = await host.start(`await tools.argument({value:${encodedSecret}}); return true;`);
      await rejecting.promise;
      expect(host.counts().argumentChecks).toBe(1); expect(host.counts().calls).toBe(0);
      const logical = await privateStorage(storage, dir);
      // Inspect actual persisted state WHILE admission is waiting on its rejecting host validator.
      expect(logical.tasks.some(t => JSON.stringify(t.input).includes('"name":"argument"'))).toBe(false);
      release.resolve();
      expect((await host.result(id, owner.id))?.status).toBe("check_failed");
      expect(host.counts().calls).toBe(0);
      await privateStorage(storage, dir);
    } finally { release.resolve(); await host.close(); await rm(dir, { recursive: true, force: true }); }
  }, 30_000);

  it("scheduler cancellation joins the actual sandbox worker exit receipt (tool-waiting VM)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "until-compute-")), clock = new Clock();
    const host = await open(await openNodeSqliteStorage(join(dir, "native.sqlite")), clock, { hold: true });
    try {
      const { owner, id } = await host.start("await tools.gate({}); return true;");
      await host.entered; expect(host.workers).toHaveLength(1); expect(host.workers[0]!.exited).toBe(false);
      await host.schedules.cancel(owner.id, "check");
      expect((await host.runtime.engine.waitForTask(id, ctx)).state.outcome.status).toBe("aborted");
      // Check before close() or manually awaiting receipt can mask a missing ToolTask join.
      expect(host.workers[0]!.exited).toBe(true);
    } finally { await host.close(); await rm(dir, { recursive: true, force: true }); }
  }, 30_000);

  it.each(["revision", "revocation", "host-version", "fingerprint", "missing-boundary"] as const)("fails closed on %s during unfinished native SQLite replay", async change => {
    const dir = await mkdtemp(join(tmpdir(), "until-revoked-")), file = join(dir, "native.sqlite"), clock = new Clock();
    const first = await open(await openNodeSqliteStorage(file), clock, { hold: true });
    try {
      const { owner, id } = await first.start("await tools.gate({}); await tools.plain({}); return true;");
      await first.entered; expect(first.counts().policyExecutions).toBeGreaterThan(0);
      if (change === "fingerprint") {
        const tasks = (await first.runtime.engine.inspect(ctx)).tasks;
        // Select the actual persisted ToolTask call input, not a fabricated task ID.
        const call = tasks.find(t => JSON.stringify(t.record.input).includes('"name":"codemode_check"'));
        if (!call) throw new Error("Missing actual codemode check task");
        await first.runtime.engine.commit(async tx => {
          const run = await tx.doc(UntilMachineIdentity, call.record.id);
          if (!run.fingerprint) throw new Error("Missing persisted native fingerprint");
          run.fingerprint = "deliberately-incompatible-native-fingerprint";
        }, ctx);
      }
      await first.close();
      const second = await open(await openNodeSqliteStorage(file), clock, {
        ...(change === "revision" ? { revision: "policy-v2" } : {}),
        ...(change === "revocation" ? { deny: true } : {}),
        ...(change === "host-version" ? { version: "acceptance-v2" } : {}),
        ...(change === "missing-boundary" ? { missingBoundary: true } : {}),
      });
      try {
        second.runtime.resume(); expect((await second.result(id, owner.id))?.status).not.toBe("matched");
        expect(second.counts().plainCalls).toBe(0);
        // An already-admitted safe child may independently resume before root fingerprint
        // cleanup. Fingerprint fences NEW admission, not reversal of admitted effects.
        if (change === "fingerprint") expect(second.counts().calls).toBeLessThanOrEqual(1);
        else expect(second.counts().calls).toBe(0);
        if (change === "revision" || change === "revocation") expect(second.counts().policyExecutions).toBeGreaterThan(0);
      } finally { await second.close(); }
    } finally { await first.close(); await rm(dir, { recursive: true, force: true }); }
  }, 30_000);
});
