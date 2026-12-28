import { z } from "zod";
import { randomUUID } from "node:crypto";
import { lifecyclePrepareResultSchema, lifecycleStatusSchema } from "@promi/protocol";
import { defineExtension, defineTool, schema as s, type ToolExecutionApi } from "@promi/runtime/native";
import type { InteractionBroker } from "../state/interaction-broker.js";

export function supervisorClient(input?: { url: string; key: string }) {
  const control = input && { ...input };
  const match = control && /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/.exec(control.url);
  const supported = !!(control && match && match[0] === control.url && Number(match[1]) <= 65535 && control.key && !/[\r\n]/.test(control.key));
  async function request<T>(path: "/status" | "/status?boundedDrain=1" | "/prepare" | "/confirm" | "/cancel", schema: { parse(value: unknown): T },
    signal: AbortSignal | undefined, check: () => void, body?: object): Promise<T> {
    check(); if (!control || !supported) throw new Error("Application supervisor unavailable");
    try {
      const timeout = AbortSignal.timeout(10000);
      const response = await fetch(`${control.url}${path}`, {
        method: path.startsWith("/status") ? "GET" : "POST", redirect: "error",
        headers: { "X-Promi-Lifecycle-Key": control.key, ...(body ? { "Content-Type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}), signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (!response.ok) throw new Error("Rejected");
      // Supervisor is trusted, but a malformed peer still cannot retain an
      // unbounded response or echo its control credential into a tool error.
      const reader = response.body?.getReader(); if (!reader) throw new Error("Empty response");
      const chunks: Uint8Array[] = []; let size = 0;
      try { for (;;) { const next = await reader.read(); if (next.done) break;
        size += next.value.byteLength; if (size > 65536) throw new Error("Oversized response"); chunks.push(next.value); } }
      finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
      const value = schema.parse(JSON.parse(Buffer.concat(chunks).toString("utf8"))); check(); return value;
    } catch {
      if (path.startsWith("/status")) throw new Error("Couldn’t read application supervisor status.");
      if (path === "/prepare") throw new Error("Couldn’t prepare the approved application operation. No job was submitted. Check status before asking again.");
      throw new Error("Couldn’t confirm the outcome of the application supervisor request. Check status before asking again.");
    }
  }
  return { supported, request, status: (signal: AbortSignal) => request("/status", lifecycleStatusSchema, signal, () => signal.throwIfAborted()) };
}

/** Existing private supervisor HTTP protocol only; never a process/restart API. */
export function createNativePlatformLifecycle(o: {
  interactions: InteractionBroker;
  supervisor?: ReturnType<typeof supervisorClient>;
  trackRebuild?(chatId: string, jobId: string): string;
  /** Re-read settings, credentials and plugins. Waits for every chat to be idle, so it is never awaited by the tool. */
  queueReload(chatId: string): void;
  /** Optional connection operations exposed through `app({ op: "connections", ... })`. */
  connections?: {
    status(): unknown;
    queueReload(chatId: string, server?: string): void;
    offerSignIn(server: string, chatId: string): unknown;
  };
  authorize(api: ToolExecutionApi, ctx: Parameters<ToolExecutionApi["agent"]>[0]): Promise<{
    publicId: string; interactive: boolean; automation: boolean; assertCurrent(): void;
  }>;
}) {
  const supervisor = o.supervisor ?? supervisorClient();
  const { supported, request } = supervisor;
  const result = (value: unknown) => ({ output: [{ type: "text" as const, text: JSON.stringify(value) }] });
  return defineExtension({ name: "promi.native-self-lifecycle", tools: [defineTool({
    name: "app", deferred: true, replay: "unsafe", executionMode: "sequential",
    description: "Promi itself. Use kind (status, reload, restart, rebuild, rollback, cancel) for host lifecycle, or op: 'connections' with action ('status', 'reload', or 'sign_in') and optional server to inspect connections, reload one or all approved connections, or offer a sign-in card. reload queues a refresh and posts the outcome in this chat; restart, rebuild, rollback and cancel (by jobId from status) each need approval. Report queued work as pending and finish your reply so it can run. An approved rebuild wakes this chat with the result.",
    parameters: s.obj({
      kind: s.opt(s.oneOf(["status", "reload", "restart", "rebuild", "rollback", "cancel"])),
      jobId: s.opt(s.str({ minLength: 1, maxLength: 256 })),
      op: s.opt(s.oneOf(["connections"])),
      action: s.opt(s.oneOf(["status", "reload", "sign_in"])),
      server: s.opt(s.str({ minLength: 1, maxLength: 256 })),
    }),
    async execute(input, api, ctx) {
      const source = await o.authorize(api, ctx);
      const checkInteractive = () => { ctx.abortSignal?.throwIfAborted(); source.assertCurrent();
        if (!source.interactive || source.automation) throw new Error("Application lifecycle requires an interactive owning chat"); };
      if (input.op !== undefined && input.kind !== undefined) throw new Error("Pass either op or kind, not both");
      if (input.op === "connections") {
        ctx.abortSignal?.throwIfAborted(); source.assertCurrent();
        if (!o.connections) throw new Error("Connections are unavailable");
        const action = input.action ?? "status";
        const server = input.server?.trim() || undefined;
        if (action === "status") return result(o.connections.status());
        checkInteractive();
        if (action === "reload") {
          o.connections.queueReload(source.publicId, server);
          return result({
            status: "queued",
            ...(server ? { server } : {}),
            message: server
              ? `Connection reload for ${server} is pending. Promi will post the outcome here.`
              : "Connections reload is pending. Promi will post the outcome here.",
          });
        }
        if (!server) throw new Error("connections sign_in requires server from status");
        return result(await o.connections.offerSignIn(server, source.publicId));
      }
      if (!input.kind) throw new Error("Pass kind or op");
      checkInteractive();
      const check = checkInteractive;
      if (input.kind !== "cancel" && input.jobId !== undefined) throw new Error("jobId is only valid for cancel");
      if (input.kind === "reload") {
        o.queueReload(source.publicId);
        return result({ status: "queued", message: "Reload is pending. Promi will post the outcome here after the reload attempt." });
      }
      if (input.kind === "cancel" && !input.jobId) throw new Error("cancel requires jobId from status");
      if (!supported) return result({ supported: false, reason: "This instance has no valid application supervisor. No lifecycle action was performed.", generation: null, rollbackAvailable: false, job: null });
      const status = await request("/status", lifecycleStatusSchema, ctx.abortSignal, check);
      if (input.kind === "status" || !status.supported) return result(status);
      if (input.kind === "cancel") {
        const job = status.job; if (!job || job.id !== input.jobId) throw new Error("Job changed; read status again");
        const answer = await o.interactions.request({ kind: "confirm", sessionId: source.publicId,
          lifecycle: { action: "cancel" }, confirmLabel: "Cancel operation",
          title: "Cancel this Promi operation?", message: `Cancel ${job.action}? It may be too late if shutdown has started.`,
          details: { label: "Details", content: `Job: ${job.id}` } }, ctx.abortSignal);
        check(); if (answer.status === "cancelled" || !answer.confirmed) return result({ cancelled: true, requested: false });
        return result(await request("/cancel", lifecycleStatusSchema, ctx.abortSignal, check, { jobId: input.jobId }));
      }
      // Optional, read-only negotiation: older supervisors reject the query and retain indefinite drain.
      const capabilitySchema = lifecycleStatusSchema.extend({ boundedDrainAvailable: z.literal(true).optional() });
      const capability = await request("/status?boundedDrain=1", capabilitySchema, ctx.abortSignal, check).catch(() => undefined);
      check();
      const interruptAfterGrace = capability?.generation === status.generation && capability?.boundedDrainAvailable;
      const drainPolicy = interruptAfterGrace
        ? "Work still running after 60 seconds will be interrupted."
        : "Active work will finish first.";
      const descriptions = {
        restart: "Restarts the current build and locks Vault.",
        rebuild: "Restarts Promi, locks Vault and replaces the older rollback build.",
        rollback: "Restarts the previous build and locks Vault.",
      };
      const answer = await o.interactions.request({ kind: "confirm", sessionId: source.publicId,
        lifecycle: { action: input.kind }, confirmLabel: { rebuild: "Rebuild", restart: "Restart", rollback: "Roll back" }[input.kind],
        title: "Confirm Promi application operation", message: `${descriptions[input.kind]}\n${drainPolicy}`,
        details: { label: "Details", format: "text", content: [
          ...(input.kind === "rebuild" ? ["Builds from local source. Locked dependencies may download. This chat will receive the result."] : []),
          `Clients will reconnect. Target generation: ${status.generation ?? "none"}.`,
        ].join("\n") } }, ctx.abortSignal);
      check(); if (answer.status === "cancelled" || !answer.confirmed) return result({ cancelled: true, requested: false });
      // The short-lived supervisor confirmation is for the two host requests,
      // not for the time a person needs to review the dialog. Never substitute a
      // newer generation for the one the person approved.
      const latest = await request("/status", lifecycleStatusSchema, ctx.abortSignal, check);
      if (!latest.supported || latest.generation !== status.generation) {
        throw new Error("The running build changed while you reviewed the operation. No job was submitted. Ask again to approve the current build.");
      }
      const prepared = await request("/prepare", lifecyclePrepareResultSchema, ctx.abortSignal, check,
        { action: input.kind, expectedGeneration: status.generation, ...(interruptAfterGrace ? { interruptAfterGrace } : {}) });
      if (prepared.action !== input.kind || prepared.expectedGeneration !== status.generation || prepared.interruptAfterGrace !== (interruptAfterGrace || undefined)) throw new Error("Supervisor prepared a different action or generation. No job was submitted.");
      const accepted = await request("/confirm", lifecycleStatusSchema, ctx.abortSignal, check,
        { confirmation: prepared.confirmation, requestId: randomUUID() });
      if (input.kind === "rebuild" && accepted.job?.action === "rebuild") {
        try {
          const receiptId = o.trackRebuild?.(source.publicId, accepted.job.id);
          return result({ ...accepted, receiptId, message: "Accepted, not completed. Finish this reply. Promi will wake this chat with the rebuild result." });
        } catch {
          // The operation was already accepted. A failed receipt is not a reason to retry it.
          return result({ ...accepted, message: "Accepted, not completed. Couldn’t arrange a notification. Finish this reply and check status after reconnecting. Do not resubmit." });
        }
      }
      return result({ ...accepted, message: "Accepted, not completed. Finish this response so active work can drain; check status after reconnecting." });
    },
  })] });
}
