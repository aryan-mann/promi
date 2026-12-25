import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { RuntimeApp, RuntimeToolCall, RuntimeToolResult } from "@promi/protocol";
import type { NestedToolExecutionResult } from "@promi/runtime/native";
import type { InteractionBroker } from "../state/interaction-broker.js";
import { isUnattended } from "../security/unattended.js";
import type { PreparedRuntimeApp } from "./prepare.js";

// These are complete operations, not a list of tool names with arbitrary arguments.
// In particular, do not let app text enter a native task, approval or policy judge.
const operations = z.discriminatedUnion("name", [
  z.strictObject({ name: z.literal("this_thread"), args: z.strictObject({ operation: z.literal("read") }) }),
  z.strictObject({ name: z.literal("schedule"), args: z.strictObject({ kind: z.literal("list") }) }),
]);
export type RuntimeOperation = z.infer<typeof operations>;
const count = z.int().nonnegative();
const activity = z.object({ messageCount: count, unreadCount: count.default(0), needsAttention: z.boolean() });
const returns = z.object({ scheduled: z.array(z.object({ dueAt: count })).max(128) });
type Result = Pick<NestedToolExecutionResult, "isError" | "structuredOutput" | "details">;
const denied = () => new Error("Runtime app access unavailable");

function project(sessionId: string, call: RuntimeOperation, result: Result): RuntimeToolResult {
  // Build a new, bounded response of numbers/booleans. Never relay diagnostics,
  // descriptions, paths, links, reminder bodies or any unreviewed output channel.
  if (result.isError !== false) throw denied();
  if (call.name === "this_thread") {
    const { thread } = z.object({ thread: z.object({ id: z.literal(sessionId), ...activity.shape }) }).parse(result.structuredOutput);
    return { ok: true, value: activity.parse(thread) };
  }
  const { scheduled } = z.object({ kind: z.literal("list"), ...returns.shape }).parse(result.details);
  return { ok: true, value: { scheduled } };
}

export interface RuntimeAppTarget {
  readonly signal: AbortSignal;
  invoke(approval: RuntimeAppApproval): Promise<Result>;
}
export interface RuntimeAppApproval {
  readonly signal: AbortSignal;
  assertCurrent(): void;
  revalidate(): void;
}
// A receipt is consumed by the exact native target prepared before the prompt.
// No JSON value, copied closure or second invocation carries this authority.
const approved = new WeakMap<RuntimeAppApproval, RuntimeAppTarget>();
export function consumeRuntimeAppApproval(target: RuntimeAppTarget, approval: RuntimeAppApproval) {
  if (approved.get(approval) !== target) throw denied();
  approved.delete(approval);
  approval.assertCurrent();
}

type View = {
  sessionId: string; actor: string; app: RuntimeApp; fingerprint: string; tools: string[];
  expiresAt: number; lifetime: AbortController;
};

/** View tokens authorize requesting a decision only. A call always needs a new
 * host choice, followed by the normal native selection, policy and source checks. */
export class RuntimeAppAccess {
  private readonly views = new Map<string, View>();
  private readonly pending = new Set<string>();
  constructor(private readonly options: {
    interactions: InteractionBroker;
    actor(sessionId: string): string | undefined;
    prepare(sessionId: string, app: RuntimeApp): PreparedRuntimeApp;
    target(sessionId: string, call: RuntimeOperation): Promise<RuntimeAppTarget>;
  }, private readonly now = Date.now) {}

  issue(sessionId: string, app: RuntimeApp, prepared: PreparedRuntimeApp): string | undefined {
    if (isUnattended() || !prepared.tools.some(name => name === "this_thread" || name === "schedule") ||
      (app.type === "app" && /\.html?$/iu.test(app.path))) return;
    const actor = this.options.actor(sessionId);
    if (!actor) return;
    const now = this.now();
    for (const [token, view] of this.views) if (now >= view.expiresAt) this.close(view.sessionId, token);
    if (this.views.size >= 64) return;
    const token = randomBytes(32).toString("base64url");
    this.views.set(token, { sessionId, actor, app: structuredClone(app), fingerprint: prepared.fingerprint,
      tools: [...prepared.tools], expiresAt: now + 60 * 60_000, lifetime: new AbortController() });
    return token;
  }

  close(sessionId: string, token: string) {
    const view = this.views.get(token);
    if (!view || view.sessionId !== sessionId) return;
    this.views.delete(token);
    view.lifetime.abort();
  }
  revoke(sessionId?: string) {
    for (const [token, view] of this.views) if (sessionId === undefined || sessionId === view.sessionId) this.close(view.sessionId, token);
  }

  async call(sessionId: string, token: string, input: RuntimeToolCall, signal?: AbortSignal): Promise<RuntimeToolResult> {
    const view = this.views.get(token);
    const refusal = { ok: false, error: "Runtime app call unavailable or denied." } as const;
    if (!view || view.sessionId !== sessionId || isUnattended() || this.pending.has(sessionId)) return refusal;
    this.pending.add(sessionId);
    try {
      const call = operations.parse(input);
      if (!view.tools.includes(call.name)) return refusal;
      Object.freeze(call.args); Object.freeze(call);
      const lifetime = AbortSignal.any([view.lifetime.signal, AbortSignal.timeout(Math.max(0, Math.min(120_000, view.expiresAt - this.now()))),
        ...(signal ? [signal] : [])]);
      const current = () => {
        lifetime.throwIfAborted();
        if (this.now() >= view.expiresAt || this.options.actor(sessionId) !== view.actor) {
          this.close(sessionId, token); throw denied();
        }
      };
      current();
      const target = await this.options.target(sessionId, call);
      const active = AbortSignal.any([lifetime, target.signal]);
      const assertCurrent = () => { active.throwIfAborted(); current(); };
      const revalidate = () => {
        assertCurrent();
        try {
          const latest = this.options.prepare(sessionId, view.app);
          if (latest.fingerprint !== view.fingerprint || !latest.tools.includes(call.name)) throw denied();
        } catch { this.close(sessionId, token); throw denied(); }
        assertCurrent();
      };
      revalidate();
      const share = call.name === "this_thread" ? "message and unread counts and attention status" : "scheduled return times";
      const answer = await this.options.interactions.request({
        kind: "confirm", sessionId, title: `Allow runtime app to call ${call.name}?`, confirmLabel: "Allow once",
        message: `Run ${call.name} ${JSON.stringify(call.args)} once and share this chat’s ${share} with the sandboxed app?`,
        details: { label: "Exact tool call", format: "json", content: JSON.stringify(call, null, 2) },
      }, active);
      if (answer.status !== "submitted" || answer.kind !== "confirm" || answer.confirmed !== true) return refusal;
      revalidate();
      const approval = Object.freeze({ signal: active, assertCurrent, revalidate });
      approved.set(approval, target);
      try {
        const result = await target.invoke(approval);
        revalidate();
        return project(sessionId, call, result);
      } finally { approved.delete(approval); }
    } catch { return refusal; }
    finally { this.pending.delete(sessionId); }
  }
}
