import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import { z } from "zod";
import { checkResultSchema, parseCheckResult } from "./schedules";
import { defineDoc, defineExtension, defineTool, hook, ToolTask, type Harness, type RestrictedToolBoundary, type ToolExecutionResult } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import type { JsonValue } from "@earendil-works/chord/json";
import { BACKGROUND_CONTEXT, withAbortSignal, type Context } from "@earendil-works/chord/context";
import type { HostCheck, HostCheckScope, CheckResult, createSchedules } from "./schedules";
import type { UntilTaskAuthority, UntilTaskCheckRun } from "./until-task-authority";
import { createScheduledToolBridge, resolveUntilOwner, unattendedDecision } from "./until-bridge";
export { resolveUntilOwner, resolveUntilOwnerTx, resolvePolicyAttendance, unattendedDecision, occurrenceKey } from "./until-bridge";

export interface UntilCodemodeOptions {
  mode?: "host-only" | "product";
  version: string;
  /** Compiled host adapters; vendor annotations cannot grant this authority. */
  tools: readonly string[];
  onWorkerStarted?(exited: Promise<void>): void;
  assertSource(source: string): void;
  readApprovedSource?(args: JsonValue): string;
  toolAlias?(name: string): string;
  assertArguments(name: string, args: unknown, context: Context): Promise<void>;
  sanitizeToolResult(result: JsonValue, context: Context, name: string): Promise<ToolExecutionResult>;
  sanitizeMachine(value: CheckResult, context: Context): Promise<CheckResult>;
}
const productOwners = new WeakMap<object, {
  schedules(): ReturnType<typeof createSchedules> | undefined;
  ready(): boolean;
  mode: "host-only" | "product";
}>();
/** Readiness belongs to this factory's actual open callback and bound authority.
 * An evaluator-shaped object or writable productExecutionReady property is not a grant. */
export function isProductUntilReady(owner: unknown, actual: ReturnType<typeof createSchedules>): boolean {
  const pin = typeof owner === "object" && owner !== null ? productOwners.get(owner) : undefined;
  return pin?.mode === "product" && pin.schedules() === actual && actual.productBound && pin.ready();
}
const denied = (): never => { throw new Error("Until authority unavailable"); };
const fixedFailure = (): ToolExecutionResult => ({ output: [], isError: true,
  diagnostics: [{ severity: "error", code: "machine_failed", message: "Restricted check failed" }] });

/** The original VM incarnation is durable so unfinished checks fail closed on a changed VM. */
export const UntilMachineIdentity = defineDoc<{ fingerprint?: string }>({
  kind: "promi.until-machine-identity", version: 1, scope: "task", initial: () => ({}), checkpointWhen: () => true,
});

/** One native QuickJS sandbox; product execution uses the existing original-check
 * owner through open(), including its final writer guard and owned-task drain. */
export function createUntilCodemode(options: UntilCodemodeOptions) {
  if (!options || !options.version || options.version.length > 100 ||
      typeof options.assertSource !== "function" || typeof options.assertArguments !== "function" ||
      typeof options.sanitizeToolResult !== "function" || typeof options.sanitizeMachine !== "function") throw new Error("Required until host policy missing");
  const mode = options.mode ?? "host-only";
  if (mode !== "host-only" && mode !== "product") throw new Error("Invalid until execution mode");
  const tools = Object.freeze([...new Set(options.tools)]);
  if (tools.length > 64 || tools.some(name => typeof name !== "string" || !name || name.length > 200)) throw new Error("Invalid until tools");
  const audited = new Set(tools);
  const bridge = createScheduledToolBridge({ restricted: true });
  const sandbox = new CodemodeSandbox({ memoryLimitBytes: 32 * 1024 * 1024, onWorkerStarted: options.onWorkerStarted });
  let engine: Harness | undefined;
  let schedules: ReturnType<typeof createSchedules> | undefined;
  let taskAuthority: UntilTaskAuthority | undefined;
  let checkName: string | undefined;
  let closed = false;
  const source = (code: unknown): string => {
    if (typeof code !== "string" || !code.trim() || code.length > 60000 || new TextEncoder().encode(code).byteLength > 240000) throw new Error("Invalid private check source");
    try { options.assertSource(code); } catch { throw new Error("Private source rejected"); }
    return code;
  };
  const authority = async (id: Parameters<typeof resolveUntilOwner>[1], ctx: Context) => {
    if (!engine || closed || mode === "product") return denied();
    const attendance = await resolveUntilOwner(engine, id, ctx);
    if (attendance.kind !== "until" || attendance.cancelled) return denied();
    if (schedules) {
      schedules.assertBoundTo(engine);
      const binding = await engine.commit(tx => schedules!.readUntilCheckTx(tx, attendance.scope), ctx);
      if (binding.productBound) return denied();
    } else if (attendance.scope.productBound || attendance.scope.binding) return denied();
    const schedule = await engine.getTask(attendance.scope.taskId, ctx), input = schedule?.input;
    if (!input || typeof input !== "object" || Array.isArray(input) || input.kind !== "until" || input.version !== options.version) return denied();
    return attendance;
  };
  const tool = defineTool({ name: "codemode_check", description: "Run an approved restricted condition check",
    callers: ["tools"], replay: "safe", parameters: obj({ code: str() }),
    structuredOutputSchema: z.toJSONSchema(checkResultSchema),
    async execute({ code }, api, ctx) {
      const boundary = api.restricted;
      if (!boundary?.root || !sandbox.joinable) return fixedFailure();
      boundary.assertExecutionScopeCurrent?.();
      const controller = new AbortController();
      const signal = ctx.abortSignal ? AbortSignal.any([ctx.abortSignal, controller.signal]) : controller.signal;
      const callCtx = withAbortSignal(signal, ctx);
      const startedAt = await api.memo("check-start", api.now(), ctx);
      const timeoutMs = boundary.deadline - api.now();
      if (timeoutMs <= 0) return fixedFailure();
      const byAlias = new Map(boundary.tools.map(name => [options.toolAlias?.(name) ?? name, name]));
      if (byAlias.size !== boundary.tools.length) return fixedFailure();
      let queue = Promise.resolve();
      let verified: Promise<boolean> | undefined;
      const run = sandbox.start(source(code), {
        startedAt, seed: Number(api.taskId) >>> 0, signal, timeoutMs,
        tools: [...byAlias.keys()].map(name => ({ name })),
        onStarted(fingerprint) {
          verified = api.commit(async tx => {
            const claim = await tx.doc(UntilMachineIdentity, api.taskId);
            claim.fingerprint ??= fingerprint;
            return claim.fingerprint === fingerprint;
          }, callCtx).catch(() => false);
          void verified.then(valid => { if (!valid) controller.abort(); });
        },
        onCall(call) {
          if (call.id > 32) { controller.abort(); return; }
          queue = queue.then(async () => {
            if (run.finished) return;
            if (!await verified) { controller.abort(); return; }
            try {
              const name = call.target === "tool" && byAlias.get(call.name);
              if (!name) return denied();
              const args = z.record(z.string(), z.json()).parse(call.args);
              try { await boundary.authorizeNested(name, args, callCtx); }
              catch { controller.abort(); return; }
              const result = await api.executeTool(name, args, callCtx, { key: `check-${call.id}`, progress: false });
              if (result.isError && result.structuredOutput === undefined) return denied();
              if (!run.finished) run.deliver(call.id, startedAt, call.id, { ok: true, value: result.structuredOutput ?? "" });
            } catch {
              if (!run.finished) run.deliver(call.id, startedAt, call.id, { ok: false, message: "Restricted tool failed" });
            }
          }).catch(() => controller.abort());
        },
      });
      try {
        const result = await run.result;
        signal.throwIfAborted();
        if (!result.ok || !await verified || api.now() >= boundary.deadline) return fixedFailure();
        const value = parseCheckResult(await options.sanitizeMachine(parseCheckResult(result.value), callCtx));
        boundary.assertExecutionScopeCurrent?.();
        return { output: [], structuredOutput: value };
      } catch { return fixedFailure(); }
      finally { controller.abort(); await run.joined; await queue; }
    },
  });
  const extension = defineExtension({ name: "promi.until-codemode", tools: [tool], hooks: [hook(ToolTask, {
    async toolBoundary(call, api, ctx): Promise<RestrictedToolBoundary | undefined> {
      if (!engine || closed) return denied();
      const attendance = await resolveUntilOwner(engine, api.taskId, ctx);
      if (attendance.kind === "interactive") return undefined;
      if (attendance.kind !== "until" || attendance.cancelled) return denied();
      if (mode === "product") {
        if (!taskAuthority || !schedules) return denied();
        taskAuthority.assertBoundTo(engine, schedules, tools);
        const proof = await taskAuthority.provePolicy(api, call.name, ctx);
        const assertCurrent = proof.guard.assertCurrent;
        const scopedTools = Object.freeze([...(proof.tools ?? tools)]);
        if (new Set(scopedTools).size !== scopedTools.length || scopedTools.some(name => !audited.has(name))) return denied();
        return {
          version: 1, root: proof.root, deadline: proof.accepted.deadline, tools: scopedTools,
          executionConversationId: proof.executionConversationId,
          assertExecutionScope: proof.assertExecutionScope,
          assertExecutionScopeCurrent: proof.assertExecutionScopeCurrent,
          async authorizeNested(name, args, callContext) {
            assertCurrent();
            if (!scopedTools.includes(name) || unattendedDecision(attendance, name, audited) !== "unattended") return denied();
            await options.assertArguments(name, args, callContext); assertCurrent();
          },
          async sanitizeResult(result, callContext) {
            try { assertCurrent(); const clean = await options.sanitizeToolResult(result, callContext, call.name); assertCurrent(); return clean; }
            catch { return fixedFailure(); }
          },
          async sanitizeMachine() { return denied(); },
        };
      }
      await authority(api.taskId, ctx);
      const root = call.name === "codemode_check" && await bridge.isIndexedRootCall(api.taskId, ctx);
      if (!root && unattendedDecision(attendance, call.name, audited) !== "unattended") return denied();
      return {
        version: 1, root, deadline: attendance.deadline, tools,
        async authorizeNested(name, args, callContext) {
          const current = await authority(api.taskId, callContext);
          if (unattendedDecision(current, name, audited) !== "unattended") return denied();
          await options.assertArguments(name, args, callContext);
        },
        async sanitizeResult(result, callContext) {
          try { await authority(api.taskId, callContext); } catch { return fixedFailure(); }
          return options.sanitizeToolResult(result, callContext, call.name);
        },
        async sanitizeMachine() { return denied(); },
      };
    },
  })] });
  // This exact callback is what the parent scheduler retains until AFTER its
  // guarded outcome/delivery commit. Never shorten lifetime with a run-finally.
  const openProduct = async (scope: HostCheckScope, ctx: Context, signal: AbortSignal) => {
    if (!engine || !schedules || !taskAuthority || closed) return denied();
    taskAuthority.assertBoundTo(engine, schedules, tools);
    const handle = await taskAuthority.open(scope, ctx, signal);
    return Object.freeze({ ...handle, run: (args: Parameters<UntilTaskCheckRun["run"]>[0]) => handle.run(source(options.readApprovedSource ? options.readApprovedSource(args) : args)) });
  };
  const check: HostCheck = {
    version: options.version, replay: "safe",
    ...(mode === "product" ? { open: openProduct } : {}),
    async run(args, ctx, signal, scope) {
      // Product must NEVER downgrade to this host-only path.
      if (mode === "product" || scope.productBound || scope.binding) return denied();
      const code = source(args), current = await authority(scope.taskId, ctx);
      if (current.scope.taskId !== scope.taskId || current.scope.conversationId !== scope.conversationId ||
          current.scope.occurrence !== scope.occurrence || current.scope.check !== scope.check) return denied();
      signal.throwIfAborted();
      const id = await bridge.admit(scope, "codemode_check", { code }, ctx);
      try {
        const result = await bridge.result(scope, id, ctx); signal.throwIfAborted();
        if (result.isError || result.structuredOutput === undefined) throw new Error("Restricted check failed");
        return parseCheckResult(result.structuredOutput);
      } finally {
        if (signal.aborted && engine) {
          const inspection = await engine.inspect(BACKGROUND_CONTEXT).catch(() => undefined);
          if (inspection && inspection.scheduling !== "closing") await bridge.abortAndJoin(scope, id, BACKGROUND_CONTEXT);
        }
      }
    },
  };
  const ready = () => {
    if (closed || mode !== "product" || !engine || !schedules || !taskAuthority || !checkName || check.open !== openProduct ||
        !schedules.hasCheck(checkName, check)) return false;
    try { schedules.assertBoundTo(engine); taskAuthority.assertBoundTo(engine, schedules, tools); return true; } catch { return false; }
  };
  const result = {
    extension, check,
    get productExecutionReady() { return ready(); },
    bindSchedules(actual: ReturnType<typeof createSchedules>, name: string) {
      if (closed || actual.productBound !== (mode === "product")) throw new Error("Until execution mode does not match schedules");
      if (!actual.hasCheck(name, check)) throw new Error("Until evaluator is not registered on these schedules");
      if (schedules && (schedules !== actual || checkName !== name)) throw new Error("Until schedules already bound");
      bridge.bindSchedules(actual); schedules = actual; checkName = name;
    },
    bindTaskAuthority(actual: UntilTaskAuthority) {
      if (closed || mode !== "product" || !engine || !schedules || (taskAuthority && taskAuthority !== actual)) return denied();
      actual.assertBoundTo(engine, schedules, tools); taskAuthority = actual;
    },
    resolveIndexedCallTx: bridge.resolveIndexedCallTx,
    resolveIndexedCall: bridge.resolveIndexedCall,
    prepare: source,
    bind(host: Harness, guard: Parameters<typeof bridge.bind>[1]) {
      if (closed || (engine && engine !== host)) throw new Error("Until already bound or closed");
      bridge.bind(host, guard); engine = host;
    },
    isIndexedRootCall: bridge.isIndexedRootCall,
    close: () => { closed = true; return sandbox.close(); },
  };
  productOwners.set(result, { mode, ready, schedules: () => schedules });
  return result;
}
