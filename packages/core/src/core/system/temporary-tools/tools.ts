import { defineExtension, defineTool, schema, type ToolExecutionApi } from "@promi/runtime/native";
import type { PromiRuntime } from "@promi/runtime";
import type { NativePrivateAuthority } from "../../vault/private-authority.js";
import type { NativeRootCallAuthority } from "../product-tools/root-call-authority.js";
import type { InteractionBroker } from "../../state/interaction-broker.js";
import type { TemporaryToolApprover, TemporaryToolStartRequest, TemporaryToolServerSummary } from "./host.js";
import { nativeTemporaryOutcome, type NativeTemporaryCallOptions, type NativeTemporaryToolsHost } from "../subagents/child-temporary-tools.js";
import { compile, formats } from "@promi/runtime/plugins";

/** Actual shared registry API; optional guards reach its physical spawn/dispatch.
 * No alternate process supervisor or model-supplied guard values. */
export interface NativeTemporaryToolsRegistry extends NativeTemporaryToolsHost {
  start(chatId: string, request: TemporaryToolStartRequest, approve: TemporaryToolApprover, signal?: AbortSignal, beforeStart?: () => void): Promise<TemporaryToolServerSummary>;
  restart(chatId: string, name: string, beforeStart?: () => void): Promise<TemporaryToolServerSummary>;
  stop(chatId: string, name: string, beforeStop?: () => void): Promise<TemporaryToolServerSummary | undefined>;
  callAsParent(chatId: string, name: string, tool: string, args: Record<string, unknown>, options?: NativeTemporaryCallOptions): ReturnType<NativeTemporaryToolsHost["callAsChild"]>;
}
export function createNativeTemporaryTools(o: {
  runtime(): PromiRuntime; roots(): NativeRootCallAuthority; privateAuthority: NativePrivateAuthority;
  registry: NativeTemporaryToolsRegistry; interactions: InteractionBroker;
  sandboxEnabled(): boolean; cwd(publicId: string): string;
}) {
  const name = schema.str({ pattern: "^[a-z][a-z0-9_-]{0,63}$" });
  type Ctx = Parameters<NativeRootCallAuthority["proveRoot"]>[3];
  async function authorize(api: ToolExecutionApi, ctx: Ctx) {
    o.privateAuthority.assertTask(api.taskId, api.models);
    const root = await o.roots().proveRoot(api.taskId, api.conversationId, api.models, ctx);
    if (!root.principal.interactive || root.principal.unattended || root.principal.automation) throw new Error("Temporary server management requires an interactive root chat");
    const source = o.runtime().captureHostRegistration(extension.name, extension);
    const guard = o.privateAuthority.retainSource(api.taskId, "promi.temporary-tools.root", signal => ({
      signal: AbortSignal.any([signal, source.signal]),
      assertCurrent() { root.assertCurrent(); source.assertCurrent(); },
      async assertFresh() { root.assertCurrent(); source.assertCurrent(); }, dispose() {},
    }));
    guard.assertCurrent(); return { root, guard };
  }
  const extension = defineExtension({ name: "promi.native-temporary-tools", tools: [defineTool({
    name: "temporary_tools", deferred: true, description: "Start, call, list, stop or explicitly restart this chat's temporary MCP servers. First registration requires user approval. Starting/restarting is denied while sandbox protection is on. Share reviewed servers with a subagent through subagents start temporary_tools; children receive separate caller tokens and immutable config.", replay: "unsafe",
    parameters: schema.union([
      schema.obj({ op: schema.lit("start"), name, command: schema.arr(schema.str({ minLength: 1, maxLength: 4000 }), { minItems: 1, maxItems: 64 }), on_change: schema.opt(schema.union([schema.lit("drain"), schema.lit("replace")])) }),
      schema.obj({ op: schema.lit("restart"), name }), schema.obj({ op: schema.lit("stop"), name }),
      schema.obj({ op: schema.lit("list"), name: schema.opt(name) }),
      schema.obj({ op: schema.lit("call"), name, tool: schema.str({ minLength: 1, maxLength: 128 }), config: schema.opt(schema.map(schema.unknown())) }),
    ]),
    async execute(args, api, ctx) {
      const { root, guard } = await authorize(api, ctx), id = root.principal.chatId;
      const signal = AbortSignal.any([guard.signal, ...(ctx.abortSignal ? [ctx.abortSignal] : [])]);
      const beforeStart = () => { signal.throwIfAborted(); guard.assertCurrent(); if (o.sandboxEnabled()) throw new Error("Temporary tools run outside the sandbox; starting/restarting requires sandbox protection off"); };
      const beforeStop = () => { signal.throwIfAborted(); guard.assertCurrent(); };
      if (args.op === "list") return { output: [{ type: "text", text: JSON.stringify({ servers: o.registry.list(id, args.name ? [args.name] : undefined) }) }] };
      if (args.op === "start") {
        beforeStart();
        const server = await o.registry.start(id, { name: args.name, command: args.command, cwd: o.cwd(id), ...(args.on_change ? { onChange: args.on_change } : {}) }, async request => {
          beforeStart();
          const answer = await o.interactions.request({ kind: "confirm", sessionId: id, title: `Start temporary tool “${request.name}”?`,
            message: `Command: ${request.command.join(" ")}\nRuns in: ${request.cwd}\nVersion: ${request.hash}\nPinned files: ${request.pinnedFiles.join(", ") || "none"}\nThis process runs outside the Bash sandbox with this chat's environment, including credentials. It remains running until stopped and can be shared with children.` }, signal);
          beforeStart(); return answer.status !== "cancelled" && answer.confirmed;
        }, signal, beforeStart);
        guard.assertCurrent(); return { output: [{ type: "text", text: JSON.stringify({ server }) }] };
      }
      if (args.op === "restart") { beforeStart(); const server = await o.registry.restart(id, args.name, beforeStart); guard.assertCurrent(); return { output: [{ type: "text", text: JSON.stringify({ server }) }] }; }
      if (args.op === "stop") { beforeStop(); const server = await o.registry.stop(id, args.name, beforeStop); guard.assertCurrent(); return { output: [{ type: "text", text: JSON.stringify({ server }) }] }; }
      const server = await o.registry.ensureRunning(id, args.name, beforeStart, { signal, assertCurrent: guard.assertCurrent }); guard.assertCurrent();
      const tool = server.tools.find(tool => tool.name === args.tool); if (!tool) throw new Error("Temporary tool unavailable");
      const arguments_ = args.config ?? {};
      if (!compile(tool.inputSchema, { formats, unresolvedRefs: "reject" }).check(arguments_)) throw new Error("Temporary tool arguments do not match schema");
      const result = await o.registry.callAsParent(id, args.name, args.tool, arguments_, { signal, expectedHash: server.hash, assertCurrent: guard.assertCurrent, beforeStart, onProgress: progress => api.output(JSON.stringify({ progress })) });
      guard.assertCurrent(); signal.throwIfAborted(); return nativeTemporaryOutcome(result);
    },
  })] });
  return { extension };
}
