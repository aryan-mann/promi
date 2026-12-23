import { defineExtension, defineTool, schema, type Extension } from "@promi/runtime/native";
import { compile, formats } from "@promi/runtime/plugins";
import type { NativeSubagents } from "./subagents.js";
import type { TemporaryToolCallOptions, TemporaryToolsHost } from "../temporary-tools/host.js";
import { z } from "zod";

/** Aliases of the actual shared physical registry contract, not a parallel facade. */
export type NativeTemporaryCallOptions = TemporaryToolCallOptions;
export type NativeTemporaryToolsHost = TemporaryToolsHost;
const json = z.json();
export function nativeTemporaryOutcome(outcome: Awaited<ReturnType<TemporaryToolsHost["callAsChild"]>>) {
  // Preserve actual JSON, never parse a surrogate or accept SDK passthrough
  // accessors/prototypes as a different runtime value. Native output is bounded.
  const checked = json.parse(outcome);
  const text = JSON.stringify(checked);
  if (new TextEncoder().encode(text).byteLength > 256 * 1024) throw new Error("Temporary tool result exceeds 256 KiB");
  return { output: [{ type: "text" as const, text }], isError: outcome.isError };
}
/** A single stable registration whose actual call scope is the real native
 * child receipt. Children cannot start/restart/stop servers or supply identity,
 * token, metadata config, parent ID or a grant. */
export function createNativeChildTemporaryTools(children: () => NativeSubagents): Extension {
  return defineExtension({ name: "promi.child-temporary-tools", tools: [defineTool({
    name: "temporary_tools", description: "List/call only the temporary servers granted for this task. config is the target tool's arguments; immutable per-child server configuration and caller identity are host-controlled.", replay: "unsafe",
    parameters: schema.union([
      schema.obj({ op: schema.lit("list") }),
      schema.obj({ op: schema.lit("call"), name: schema.str({ minLength: 1, maxLength: 64 }), tool: schema.str({ minLength: 1, maxLength: 128 }), config: schema.opt(schema.map(schema.unknown())) }),
    ]),
    async execute(args, api, ctx) {
      const scope = await children().temporaryScope(api);
      const names = scope.grant.tools.map(tool => tool.name);
      scope.guard.assertCurrent();
      if (args.op === "list") {
        const servers = scope.host.list(scope.grant.chatId, names).map(server => ({ name: server.name, status: server.status, tools: server.tools }));
        scope.guard.assertCurrent(); return { output: [{ type: "text", text: JSON.stringify({ servers }) }] };
      }
      if (!names.includes(args.name)) throw new Error("Temporary server not granted to this child");
      const signal = AbortSignal.any([scope.guard.signal, ...(ctx.abortSignal ? [ctx.abortSignal] : [])]);
      const expectedHash = scope.hashes[args.name];
      if (!expectedHash) throw new Error("Missing frozen temporary server version");
      const options: NativeTemporaryCallOptions = { signal, expectedHash, assertCurrent: scope.guard.assertCurrent, beforeStart: scope.beforeStart };
      await scope.host.ensureRunning(scope.grant.chatId, args.name, undefined, options);
      scope.guard.assertCurrent();
      const servers = scope.host.list(scope.grant.chatId, [args.name]);
      const definition = servers[0]?.tools.find(tool => tool.name === args.tool);
      if (servers.length !== 1 || !definition) throw new Error("Temporary tool unavailable");
      const arguments_ = args.config ?? {};
      const validator = compile(definition.inputSchema, { formats, unresolvedRefs: "reject" });
      if (!validator.check(arguments_)) throw new Error("Temporary tool arguments do not match its input schema");
      // Core validates supplied JSON; the registry injects the immutable grant in
      // _meta, independently of these tool arguments.
      z.record(z.string(), json).parse(arguments_);
      const host: NativeTemporaryToolsHost = scope.host;
      const outcome = await host.callAsChild(scope.sessionId, scope.grant, args.name, args.tool, arguments_, {
        ...options,
        onProgress: progress => api.output(JSON.stringify({ progress })),
      });
      scope.guard.assertCurrent(); signal.throwIfAborted(); return nativeTemporaryOutcome(outcome);
    },
  })] });
}
