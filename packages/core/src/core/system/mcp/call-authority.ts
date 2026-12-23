import type { PromiRuntime } from "@promi/runtime";
import type { NativeContext, ToolExecutionApi } from "@promi/runtime/plugins";
import type { NativePrivateAuthority } from "../../vault/private-authority.js";
import type { NativeRootCallAuthority } from "../product-tools/root-call-authority.js";
import type { NativeSubagents } from "../subagents/subagents.js";
import type { NativeHostOperations } from "../product-tools/host-operations.js";
/** Concrete actual-task dispatch. A denied child receipt NEVER becomes a parent/root
 * alias. Native's exact callable-tool/extension selection remains authoritative. */
export class NativeMcpCallAuthority {
  constructor(private readonly o: { runtime: PromiRuntime; authority: NativePrivateAuthority; roots: NativeRootCallAuthority; children: NativeSubagents; hostOperations: NativeHostOperations }) {}
  async prove(api: Pick<ToolExecutionApi, "taskId" | "conversationId" | "models">, ctx: NativeContext) {
    this.o.authority.assertTask(api.taskId, api.models);
    const conversation = await this.o.runtime.engine.commit(tx => tx.conversation(api.conversationId), ctx);
    if (!conversation) throw new Error("MCP caller conversation unavailable");
    if (conversation.owner) {
      const app = await this.o.hostOperations.privateAttendance(api.taskId);
      if (app?.fromMcpApp) return { chatId: app.sessionId, interactive: app.interactive, unattended: false, fromMcpApp: true, assertCurrent: app.assertCurrent };
      const child = await this.o.children.proveChild(api.taskId, api.conversationId, api.models);
      child.guard.assertCurrent();
      return { chatId: child.parentPublicId, interactive: false, unattended: true, assertCurrent: child.guard.assertCurrent };
    }
    const root = await this.o.roots.proveRoot(api.taskId, api.conversationId, api.models, ctx);
    root.assertCurrent();
    return { chatId: root.principal.chatId, interactive: root.principal.interactive, unattended: root.principal.unattended, assertCurrent: root.assertCurrent };
  }
}
