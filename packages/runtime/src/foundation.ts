import { createToolIntent } from "@side-labs/meta-harness";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import { defineExtension, section, type PromptSection } from "@earendil-works/pi-durable";
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { createToolGatewayExtension } from "./tool-gateway";

/**
 * Native prompt/tool-gateway/QuickJS composition. No Coding Agent events, schema shadow registry or second interpreter.
 * Pi's `tool_search` is deliberately not installed: it changes the provider tool list mid-chat, which depends on provider
 * support. The fixed search_tools/read_tools/call_tools gateway works the same everywhere.
 */
export function createNativeFoundation(options: {
  role: string;
  sections?: readonly PromptSection[];
  /** Why a known tool is missing in this instance; search_tools, read_tools and call_tools report it. */
  unavailableTool?(name: string): string | undefined;
  /** Which area a tool belongs to; shown and filterable in search_tools. */
  toolGroup?(name: string): string | undefined;
}) {
  const sandbox = new CodemodeSandbox({ memoryLimitBytes: 256 * 1024 * 1024 });
  const prompt = defineExtension({ name: "promi.prompt", sections: [
    section("preamble", () => options.role, { tag: false }),
    ...(options.sections ?? []),
    section("promi_tool_use", () => "Use search_tools, then read_tools, then call_tools to discover and run tools you are not shown upfront. For intent or usage give a short user-facing purpose, not a result, private reasoning or secrets. For call_tools put intent beside tool and parameters, not inside the target arguments. Code mode calls the same authorized tools through native nested execution. Search and discovery do not grant filesystem access, permission for external effects, or credentials. Do not retry a possibly performed external action merely because its result was lost."),
  ] });
  const codemode = createCodemodeExtension({ sandbox, models: false });
  const gateway = createToolGatewayExtension({ ...(options.unavailableTool ? { unavailable: options.unavailableTool } : {}), ...(options.toolGroup ? { group: options.toolGroup } : {}) });
  // These registrations are stable across catalog changes. Never wrap other
  // tools by name: Promi pins the exact executable for cold permission recovery.
  const intent = createToolIntent([...(gateway.tools ?? []), ...(codemode.tools ?? [])]);
  let closed = false;
  return {
    extensions: [intent, prompt, codemode, gateway],
    /** Close only after the owning runtime has settled its native invocations. */
    async close() { if (!closed) { closed = true; await sandbox.close(); } },
  };
}
