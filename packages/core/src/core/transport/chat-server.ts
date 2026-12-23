import { randomUUID } from "node:crypto";
import { measurePerformance, validPerformanceTraceId, withPerformanceTrace } from "../lifecycle/performance.js";
import { createHost, type Ctx, type Link, type Readable } from "@earendil-works/chord";
import { chatWireError, chatWireLink } from "../chats/errors.js";
import { Chat, Presentation, chatPromptSchema, chatSubmitSchema, createChatSchema, modelRefSchema, modelEffortSelectionSchema, thinkingLevelSchema, type CreateChatOptions, type SessionSnapshot } from "@promi/protocol";
import { AppError } from "./errors.js";
import type { ChatRuntime, ChatService } from "../chats/runtime.js";
import { AttachmentState } from "./chord-state.js";
import { PresentationController } from "./presentation-controller.js";
import { RuntimeDemandRegistry, type RuntimeDemand } from "./runtime-demand.js";

type Principal = { kind: "host" } | { kind: "client"; presentationId: string };
type Controller<R extends ChatRuntime> = PresentationController<RuntimeDemand<R>["runtime"]>;
export interface ChatServerConnection {
  readonly presentationId: string;
  close(): Promise<void>;
}
export interface ChatServer {
  readonly serverId: string;
  /** Only call after authenticating the socket and enforcing origin/generation/size policy. */
  accept(link: Link): ChatServerConnection;
  close(): Promise<void>;
}

/** One host, server-minted connection principals, product-owned attachment authority. */
export function createChatServer<R extends ChatRuntime>(service: ChatService<R>, options: {
  serverId: string;
  onError?(error: unknown): void;
}): ChatServer {
  const report = (error: unknown) => { try { options.onError?.(error); } catch { /* logging cannot break cleanup */ } };
  const failure = (error: unknown) => chatWireError(error, report);
  const guard = <T>(fn: () => T): T => { try { return fn(); } catch (error) { throw failure(error); } };
  const request = async <T>(fn: () => T | Promise<T>): Promise<T> => {
    try { return await fn(); } catch (error) { throw failure(error); }
  };
  const demands = new RuntimeDemandRegistry(service, report);
  const controllers = new Map<string, Controller<R>>();
  const connections = new Set<ChatServerConnection>();
  const host = createHost<Principal>({
    name: "server", self: { kind: "host" }, onError: report,
    principalKey: (principal) => principal.kind === "host" ? "host" : `client:${principal.presentationId}`,
  });
  const controllerFor = (principal: Principal): Controller<R> => {
    if (principal.kind !== "client") throw new AppError("invalid_request", "A client presentation is required");
    const controller = controllers.get(principal.presentationId);
    if (!controller) throw new AppError("invalid_request", "This connection is closed");
    return controller;
  };
  host.serve(Presentation, (_input, principal) => guard(() => {
    // Ctx.principal inside a method is HOST; authority is this factory's captured principal.
    const controller = controllerFor(principal);
    return {
      variant: "default" as const,
      state: controller.state,
      list: () => request(() => { controllerFor(principal); return service.listSessions(); }),
      create: (input: CreateChatOptions, ctx: Ctx) => request(() => controller.select(async () => {
        const lease = await service.createSession(createChatSchema.parse(input));
        try { return lease.runtime.sessionId; } finally { await lease.release(); }
      }, ctx.signal)),
      attach: ({ sessionId, traceId }: { sessionId: string; traceId?: string }, ctx: Ctx) => request(() =>
        withPerformanceTrace(validPerformanceTraceId(traceId), () =>
          measurePerformance("selection.acquire", () => controller.select(sessionId, ctx.signal)))),
      detach: ({ attachmentId }: { attachmentId: string }) => request(() => controller.detach(attachmentId)),
    };
  }));
  host.serve(Chat, (input, principal, self) => {
    const current = () => controllerFor(principal).attachment(input.sessionId, input.attachmentId);
    guard(current);
    const view = self.resource("view", {
      version: 1,
      open: () => guard(() => {
        const attachment = current();
        attachment.capability.assertCurrent();
        const state = new AttachmentState(attachment.demand.runtime.state);
        const stop = () => state.close();
        const ended = attachment.ended;
        ended.addEventListener("abort", stop, { once: true });
        return { state, stop, ended };
      }),
      close: ({ state, stop, ended }) => {
        ended.removeEventListener("abort", stop);
        state.close();
      },
    });
    const state: Readable<SessionSnapshot> = {
      get value() { return view.value.state.value; },
      subscribe: (listener) => view.value.state.subscribe(listener),
      events: (listener) => view.value.state.events(listener),
    };
    const mutate = <T>(operation: (runtime: R, capability: import("./session-presentation.js").SessionPresentation) => T | Promise<T>) => request(() => {
      const attachment = current();
      attachment.capability.assertCurrent();
      const runtime = attachment.demand.runtime.agent;
      if (runtime.isDisposed) throw new AppError("not_found", "Conversation is closed");
      return operation(runtime, attachment.capability);
    });
    return {
      variant: "default",
      state,
      // No Chord signal enters accepted work. Queue and native command scopes own cancellation.
      submit: (input) => mutate((runtime, capability) => runtime.submitMessage({ ...chatSubmitSchema.parse(input), images: [] }, capability)),
      steer: (input) => mutate((runtime) => runtime.steer(chatPromptSchema.parse(input))),
      abort: () => mutate((runtime) => runtime.abort()),
      setModel: (input) => mutate((runtime) => runtime.setModel(modelRefSchema.parse(input))),
      setThinking: (input) => mutate((runtime) => runtime.setThinking(thinkingLevelSchema.parse(input))),
      setModelEffort: (input) => mutate((runtime) => {
        const pair = modelEffortSelectionSchema.parse(input);
        return runtime.setModelEffort(pair.model, pair.thinkingLevel);
      }),
    };
  });
  let closing: Promise<void> | undefined;
  return {
    serverId: options.serverId,
    accept(link) {
      if (closing || link.closed) throw new AppError("invalid_request", "Chat server connection is closed");
      const presentationId = randomUUID();
      const controller = new PresentationController(options.serverId, {
        acquire: (id) => demands.acquire(id),
        capture: ({ agent }, capability) => service.captureNativePresentation(agent, capability),
        onError: report,
      });
      controllers.set(presentationId, controller);
      let closed: Promise<void> | undefined;
      const connection: ChatServerConnection = {
        presentationId,
        close() {
          if (closed) return closed;
          controllers.delete(presentationId);
          // close() fences synchronously before its first await. Install the promise before
          // link.close invokes close callbacks; no RPC context or admitted work is aborted here.
          closed = controller.close().finally(() => { connections.delete(connection); });
          link.close("Presentation closed");
          return closed;
        },
      };
      connections.add(connection);
      link.onClose(() => { void connection.close().catch(report); });
      try { host.accept(chatWireLink(link, report), { principal: { kind: "client", presentationId }, kind: "client", maxCalls: 32 }); }
      catch (error) { void connection.close().catch(report); throw failure(error); }
      return connection;
    },
    close() {
      return closing ??= (async () => {
        await Promise.all([...connections].map((connection) => connection.close()));
        await host.close();
        await demands.close();
      })();
    },
  };
}
