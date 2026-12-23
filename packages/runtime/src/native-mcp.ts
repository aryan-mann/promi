import type { JsonValue } from "@earendil-works/chord/json";
import { defineExtension, defineTool, type Extension, type ToolExecutionApi, type ToolExecutionResult, type ToolRegistration } from "@earendil-works/pi-durable";
import { compile } from "@earendil-works/pi-schema";
import { formats } from "@earendil-works/pi-schema/formats";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { CallToolResultSchema, ReadResourceResultSchema, type CallToolResult, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { MAX_MCP_SOURCE_TOOLS } from "./native-mcp-limits.js";

const MAX_BYTES = 256 * 1024;
const TIMEOUT_MS = 60_000;
/** Strict bounded copy. No parse surrogate, getter execution, dropped undefined or nonfinite numbers. */
function json(value: unknown): JsonValue {
  let nodes = 0;
  const seen = new Set<object>();
  function visit(value: unknown, depth: number): JsonValue {
    if (++nodes > 32_768 || depth > 64) throw new Error("MCP JSON exceeds structural limits");
    if (value === null || typeof value === "string" || typeof value === "boolean") return value;
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value !== "object" || value === null || seen.has(value)) throw new Error("Unsupported non-JSON MCP value");
    seen.add(value);
    try {
      if (Array.isArray(value)) return Array.from(value, item => visit(item, depth + 1));
      if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) throw new Error("Unsupported MCP object prototype");
      const result: { [key: string]: JsonValue } = {};
      for (const key of Reflect.ownKeys(value)) {
        if (typeof key !== "string") throw new Error("Unsupported MCP symbol property");
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (!descriptor || !("value" in descriptor)) throw new Error("Unsupported MCP accessor");
        Object.defineProperty(result, key, { value: visit(descriptor.value, depth + 1), enumerable: true, configurable: true, writable: true });
      }
      return result;
    } finally { seen.delete(value); }
  }
  const copied = visit(value, 0);
  if (new TextEncoder().encode(JSON.stringify(copied)).byteLength > MAX_BYTES) throw new Error("MCP JSON exceeds byte limit");
  return copied;
}
function object(value: unknown): { [key: string]: JsonValue } {
  const copied = json(value);
  if (copied === null || typeof copied !== "object" || Array.isArray(copied)) throw new Error("Expected MCP JSON object");
  return copied;
}
type NativeContext = Parameters<ToolRegistration["execute"]>[2];
export interface NativeMcpSourceOptions {
  /** Stable owner-assigned namespace; never supplied by the server/model. */
  readonly id: string;
  readonly client: Client;
  readonly enabled: () => boolean;
  /** Optional native resource tools. Reads stay on this connection, never fetch resource URLs. */
  readonly resources?: boolean;
  /** Host binds actual task private authority and source proof, not argument-supplied IDs.
   * Must run work in the host's task-private request scope, and guard final native publication.
   * A shared authenticated transport must NOT infer the caller from its last request. */
  readonly invoke?: (api: ToolExecutionApi, context: NativeContext, work: () => Promise<ToolExecutionResult>) => Promise<ToolExecutionResult>;
}
function content(result: CallToolResult): NonNullable<ToolExecutionResult["output"]> {
  const output: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }> = [];
  for (const block of result.content) {
    switch (block.type) {
      case "text": output.push({ type: "text", text: block.text }); break;
      case "image": output.push({ type: "image", data: block.data, mimeType: block.mimeType }); break;
      case "resource":
        output.push({ type: "text", text: "text" in block.resource ? block.resource.text : `[Binary resource ${block.resource.uri}; ${block.resource.mimeType ?? "application/octet-stream"}]` }); break;
      case "resource_link": output.push({ type: "text", text: `[Resource ${block.name}: ${block.uri}]${block.description ? ` ${block.description}` : ""}` }); break;
      case "audio": output.push({ type: "text", text: `[Audio output: ${block.mimeType}; retained in tool details, not transcribed]` }); break;
    }
  }
  return output;
}
/** Genuine native tools; transport/credential/source ownership belongs to the host. */
export function createNativeMcpSource(options: NativeMcpSourceOptions) {
  const { id, client, enabled } = options;
  if (!/^[a-z][a-z0-9-]{0,15}$/.test(id)) throw new Error("MCP source id must be a short lowercase namespace");
  const name = `mcp.source.${id}`;
  let disposed = false;
  let epoch = new AbortController();
  function authorized(token: AbortController) {
    if (disposed || token !== epoch || token.signal.aborted || !enabled()) throw new Error(`MCP source ${id} is revoked or stale`);
  }
  function revoke() { epoch.abort(new Error(`MCP source ${id} revoked`)); epoch = new AbortController(); }
  function scoped(api: ToolExecutionApi, context: NativeContext, token: AbortController, work: (signal: AbortSignal) => Promise<ToolExecutionResult>): Promise<ToolExecutionResult> {
    authorized(token);
    const signal = context.abortSignal === undefined ? token.signal : AbortSignal.any([token.signal, context.abortSignal]);
    const run = async () => {
      authorized(token); signal.throwIfAborted();
      try {
        const result = await work(signal);
        authorized(token); signal.throwIfAborted(); return result;
      } catch {
        // Transport errors can embed credential-bearing URLs/headers. Never retain their cause.
        throw new Error("MCP request failed, returned invalid data, or was revoked. If dispatched, effects may have occurred; do not retry automatically.");
      }
    };
    return options.invoke ? options.invoke(api, context, run) : run();
  }
  function tool(definition: Tool, token: AbortController) {
    if (!/^[A-Za-z0-9_-]{1,36}$/.test(definition.name)) throw new Error("Unsupported MCP tool name (maximum 36 ASCII name characters)");
    if (definition.execution?.taskSupport === "required") throw new Error("MCP task-required tools are unsupported");
    const parameters = object(definition.inputSchema);
    const structuredOutputSchema = definition.outputSchema === undefined ? {} : object(definition.outputSchema);
    compile(parameters, { formats, unresolvedRefs: "reject" });
    const outputValidator = compile(structuredOutputSchema, { formats, unresolvedRefs: "reject" });
    return defineTool({
      name: `mcp__${id}__${definition.name}`, description: definition.description ?? `Call ${definition.name} on MCP source ${id}`,
      parameters, structuredOutputSchema, replay: "unsafe",
      execute(args, api, context) { return scoped(api, context, token, async signal => {
        const result = CallToolResultSchema.parse(await client.callTool({ name: definition.name, arguments: object(args) }, CallToolResultSchema, { signal, timeout: TIMEOUT_MS, maxTotalTimeout: TIMEOUT_MS }));
        authorized(token); signal.throwIfAborted(); json(result);
        const output = content(result), isError = result.isError === true;
        const structured = result.structuredContent === undefined ? undefined : object(result.structuredContent);
        if (!isError && definition.outputSchema !== undefined && structured === undefined) throw new Error("MCP outputSchema requires structuredContent");
        if (structured !== undefined && !outputValidator.check(structured)) throw new Error("MCP structuredContent does not match output schema");
        const fallback = output.length === 1 && output[0]?.type === "text" ? output[0].text : output.length === 0 ? "" : json(output);
        return { output, isError,
          // Full bounded MCP content and app metadata are UI data, never HTML execution authority.
          details: { mcp: object(result), ...(definition._meta ? { toolMeta: object(definition._meta) } : {}) },
          ...(structured !== undefined ? { structuredOutput: structured } : !isError && definition.outputSchema === undefined ? { structuredOutput: fallback } : {}),
          ...(isError ? { diagnostics: [{ severity: "error" as const, code: "mcp_tool_error", message: result.content.filter(b => b.type === "text").map(b => b.text).join("\n") || "MCP tool failed" }] } : {}),
        };
      }); },
    });
  }
  function resourceTools(token: AbortController) {
    return [defineTool({
      name: `mcp__${id}__resources_list`, description: `List resources on MCP source ${id}; resource URIs are not external web fetches`,
      parameters: { type: "object", properties: { cursor: { type: "string" } }, additionalProperties: false }, structuredOutputSchema: {}, replay: "unsafe",
      execute(args, api, context) { return scoped(api, context, token, async signal => {
        const input = object(args);
        if (input.cursor !== undefined && typeof input.cursor !== "string") throw new Error("Invalid resource cursor");
        const result = object(await client.listResources(typeof input.cursor === "string" ? { cursor: input.cursor } : {}, { signal, timeout: TIMEOUT_MS }));
        return { output: [{ type: "text", text: JSON.stringify(result) }], structuredOutput: result };
      }); },
    }), defineTool({
      name: `mcp__${id}__resources_read`, description: `Read a resource by URI from MCP source ${id}; never follows external resource links automatically`,
      parameters: { type: "object", properties: { uri: { type: "string", minLength: 1, maxLength: 4096 } }, required: ["uri"], additionalProperties: false }, structuredOutputSchema: {}, replay: "unsafe",
      execute(args, api, context) { return scoped(api, context, token, async signal => {
        const input = object(args); if (typeof input.uri !== "string") throw new Error("Invalid resource URI");
        const result = ReadResourceResultSchema.parse(await client.readResource({ uri: input.uri }, { signal, timeout: TIMEOUT_MS }));
        const value = object(result);
        return { output: result.contents.map(block => ({ type: "text" as const, text: "text" in block ? block.text : `[Binary resource ${block.uri}; retained in tool details]` })), structuredOutput: value, details: { mcp: value } };
      }); },
    })];
  }
  return {
    revoke,
    dispose() { disposed = true; revoke(); },
    async refresh(): Promise<Extension> {
      revoke(); const token = epoch; authorized(token);
      const tools: Tool[] = [], cursors = new Set<string>(); let cursor: string | undefined;
      for (let page = 0; page < 16; page++) {
        const result = await client.listTools(cursor === undefined ? {} : { cursor }, { signal: token.signal, timeout: TIMEOUT_MS, maxTotalTimeout: TIMEOUT_MS });
        authorized(token); json(result); tools.push(...result.tools);
        if (tools.length > MAX_MCP_SOURCE_TOOLS) throw new Error(`MCP source exceeds ${MAX_MCP_SOURCE_TOOLS} tools`);
        cursor = result.nextCursor;
        if (cursor === undefined) {
          const names = new Set(tools.map(item => item.name));
          if (names.size !== tools.length || (options.resources && (names.has("resources_list") || names.has("resources_read")))) throw new Error("Duplicate MCP tool name");
          return defineExtension({ name, tools: [...tools.map(item => tool(item, token)), ...(options.resources ? resourceTools(token) : [])] });
        }
        if (cursors.has(cursor)) throw new Error("Repeated MCP tools cursor"); cursors.add(cursor);
      }
      throw new Error("MCP discovery exceeds 16 pages");
    },
  };
}
