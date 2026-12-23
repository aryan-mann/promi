import { context } from "@promi/runtime/native";
import { assertOutsideNativeTask, ConversationDirectory } from "@promi/runtime";
import { NativeHostActionFence } from "../product-tools/host-action-fence.js";
import { createNativePluginCommands } from "./commands.js";
import type { NativePluginManager } from "./manager.js";
import type { NativePromiService } from "../../chats/service.js";
import type { SessionStore } from "../../chats/session-store.js";
import type { InteractionBroker } from "../../state/interaction-broker.js";
import { rowIdentity, ready, ProductChat } from "../product-tools/state.js";

/** Authenticated HUMAN HTTP command ingress only. It supplies a real native read
 * capability, never ToolExecutionApi, Models, root aliases or unchecked execute. */
export function createNativeApplicationCommands(o: {
  plugins(): NativePluginManager; service(): NativePromiService; store: SessionStore; interactions: InteractionBroker;
}) {
  const controllers = new Set<AbortController>(); let closed = false;
  const commands = createNativePluginCommands({ plugins: o.plugins,
    host: { withContext: (id, mode, operation) => o.service().lifecycle.fresh(async () => {
      if (closed) throw new Error("Native command ingress closed");
      const service = o.service(), row = o.store.get(id); if (!row || row.sessionFile) throw new Error("Unknown native root command caller");
      const identity = rowIdentity(row), c = await service.native.conversation(id), controller = new AbortController();
      controllers.add(controller);
      const nativeContext = context.withAbortSignal(controller.signal, context.BACKGROUND_CONTEXT);
      const assertRow = () => { controller.signal.throwIfAborted(); const current = o.store.get(id);
        if (closed || !current || current.sessionFile || rowIdentity(current) !== identity) throw new Error("Original command caller changed"); };
      const fence = new NativeHostActionFence([controller.signal], assertRow), check = fence.assertCurrent;
      try {
        const directory = await fence.observe<Readonly<ReturnType<typeof ConversationDirectory.definition.initial>>>(observer => service.native.engine.observeDoc(ConversationDirectory, observer, nativeContext),
          value => value.chats.filter(item => item.publicId === id).map(item => ({ id: item.id, publicId: item.publicId })));
        if (directory.chats.filter(item => item.publicId === id).length !== 1 || !directory.chats.some(item => item.publicId === id && item.id === c.id)) throw new Error("Command native root changed");
        await fence.observe<Readonly<ReturnType<typeof ProductChat.definition.initial>>>(observer => service.native.engine.observeDoc(ProductChat, c.id, observer, nativeContext),
          value => ({ phase: value.phase, publicId: value.publicId, rowIdentity: value.rowIdentity, legacy: value.legacy }));
        await c.commit(async tx => { if ((await tx.conversation(c.id))?.owner) throw new Error("Command caller is not a root"); await ready(tx, c.id, id, identity); }, nativeContext, { beforeCommit: check });
        if (mode === "idle") {
          assertOutsideNativeTask("Waiting to run a plugin command");
          await c.waitForIdle(nativeContext);
        }
        check(); await service.awaitNativeTarget(id); check();
        return await operation({ chatId: id, signal: controller.signal, nativeContext,
          conversation: Object.freeze({ id: c.id,
            async entries(...args: Parameters<typeof c.entries>) { check(); const value = await c.entries(...args); check(); return value; },
            async context(...args: Parameters<typeof c.context>) { check(); const value = await c.context(...args); check(); return value; },
          }), assertCurrent: check,
          notify(message, level) { check(); o.interactions.notify(id, message, level); },
          async select(title, choices) {
            check(); if (mode === "completion") throw new Error("Command completion cannot open dialogs");
            const result = await o.interactions.request({ kind: "select", sessionId: id, title, options: [...choices] }, controller.signal);
            check(); return result.status === "submitted" && result.kind === "select" ? result.value : undefined;
          },
          async submit(text) {
            check(); if (mode === "completion" || /^\s*\//u.test(text)) throw new Error("Native command submit accepts ordinary message text, not another command");
            await service.submitSessionMessage(id, { text, images: [] }); check();
          },
        });
      } finally { fence.dispose(); controller.abort(); controllers.delete(controller); }
    }, "human native command") },
  });
  return { ...commands, close() { closed = true; for (const controller of controllers) controller.abort(); controllers.clear(); } };
}
