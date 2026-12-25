import { join } from "node:path";
import { computerHostRequestSchema, type ComputerProvider } from "@promi/protocol";
import { context, type TaskGraph } from "@promi/runtime/native";
import type { PromiRuntime } from "@promi/runtime";
import type { NativePluginCallers } from "./callers.js";
import type { NativeJson, NativePluginService } from "./contract.js";
import type { ComputerBroker } from "../contributions/computers.js";
import { NativeHostActionFence } from "../product-tools/host-action-fence.js";

/** One interactive root, not a page, automation, hidden handler or caller-supplied chat. */
export function computerService(options: {
  callers: NativePluginCallers; runtime: PromiRuntime; cache: string;
  broker(): ComputerBroker; present(id: string, provider: ComputerProvider): void;
}): NativePluginService {
  return async (inv, raw, ctx): Promise<NativeJson> => {
    const request = computerHostRequestSchema.parse(raw);
    const caller = await options.callers.resolve(inv, ctx);
    const { chatId, rootTaskId } = caller;
    if (!chatId || rootTaskId === undefined || caller.fromPage || !caller.interactive) throw new Error("Computer use needs an interactive chat");
    caller.assertCurrent();
    const broker = options.broker(), source = inv.source.identity;
    const signal = ctx.abortSignal ?? new AbortController().signal;
    const providers = broker.providers();
    switch (request.operation) {
      case "context":
        if (!providers.some(p => p.plugin === inv.source.plugin && p.generation === inv.source.revision)) throw new Error("Computer provider unavailable");
        return { chatId, cache: join(options.cache, "computer-drivers", inv.source.plugin) };
      case "providers": return { providers };
      case "targets": {
        const targets = await broker.targets(chatId, request.request.plugin, request.request.provider, signal);
        caller.assertCurrent(); return { targets };
      }
      case "present": {
        const p = providers.find(p => p.plugin === (request.plugin ?? inv.source.plugin) && p.id === request.provider);
        if (!p) throw new Error("Unknown computer provider");
        options.present(chatId, p); return { status: "presented" };
      }
      case "step": {
        const result = await broker.step(chatId, source, request.sessionId, request.step, signal, rootTaskId);
        caller.assertCurrent(); return { status: "done", result };
      }
      case "call": {
        const result = await broker.callAgent(chatId, source, request.sessionId, request.command, signal, rootTaskId);
        caller.assertCurrent(); return { status: "done", result };
      }
      case "start": case "open": {
        const p = providers.find(p => p.plugin === request.request.plugin && p.id === request.request.provider);
        if (!p || (request.operation === "start" && (p.plugin !== inv.source.plugin || !request.request.scopes.includes("agent-observe")))) throw new Error("Unknown computer provider");
        // The ToolTask ends between observations. Only the original live root can span the loop.
        const owner = new NativeHostActionFence([], () => {});
        let opened: string | undefined;
        try {
          await owner.observe<TaskGraph>(observer => options.runtime.engine.observeTaskGraph(observer, context.BACKGROUND_CONTEXT), graph => {
            const root = graph.tasks[String(rootTaskId)];
            if (!root || root.abortRequested || root.blocked || root.state.status === "completing" || root.conversationId !== inv.conversationId) throw new Error("Computer turn ended");
            return root.id;
          });
          caller.assertCurrent();
          const { session } = await broker.open(chatId, request.request, { kind: "agent", source, rootTaskId, semantic: request.operation === "start" }, AbortSignal.any([owner.signal, signal]));
          opened = session.id;
          caller.assertCurrent(); owner.assertCurrent();
          broker.bindOwner(chatId, session.id, owner.signal, owner.dispose);
          options.present(chatId, p);
          return { status: "opened", session };
        } catch (error) {
          if (opened) broker.stop(chatId, opened);
          owner.dispose(); throw error;
        }
      }
    }
  };
}
