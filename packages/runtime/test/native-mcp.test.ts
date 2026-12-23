// UNRUN: real MCP protocol peers + native Harness; no captured execute callbacks or shaped APIs.
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxProvider, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, defineExtension, defineTool, Harness, hook, MemoryStorage, ToolTask, type JsonObject, type NestedToolExecutionResult } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { obj, str, num } from "@earendil-works/pi-schema";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolRequestSchema, ListToolsRequestSchema, ListResourcesRequestSchema, ReadResourceRequestSchema, type CallToolResult, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it } from "vitest";
import { NativeMcpConnection } from "../src/native-mcp-connection";
function latch() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }
for (const backend of ["memory", "sqlite"] as const) describe(`native MCP connection / ${backend}`, () => {
  it("connects real peers, preserves rich channels/resources, validates nested calls, revokes in flight and requires explicit reload", async () => {
    const registry = createRegistry(), calls: string[] = [], results: NestedToolExecutionResult[] = [];
    const started = latch(), cancelled = latch();
    const parameters: Tool["inputSchema"] = { type: "object", properties: { n: { type: "integer", minimum: 1 } }, required: ["n"], additionalProperties: false };
    const schema: NonNullable<Tool["outputSchema"]> = { type: "object", properties: { doubled: { type: "integer" } }, required: ["doubled"], additionalProperties: false };
    let definitions: Tool[] = ["double", "fail", "bad", "image", "nonjson", "plain", "resource", "slow"].map(name => ({ name, inputSchema: parameters,
      ...(["double", "fail", "bad"].includes(name) ? { outputSchema: schema } : {}) }));
    let server: Server | undefined, enabled = true;
    let installed: import("@earendil-works/pi-durable").Extension | undefined;
    const connection = new NativeMcpConnection({ id: "ref", enabled: () => enabled,
      pin: () => { const pin = new AbortController(); return { signal: pin.signal, assertCurrent() { pin.signal.throwIfAborted(); }, dispose() { pin.abort(); } }; },
      source: { resources: true },
      transport: async () => {
        server = new Server({ name: "reference", version: "1" }, { capabilities: { tools: { listChanged: true }, resources: {} } });
        server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: definitions }));
        server.setRequestHandler(ListResourcesRequestSchema, async () => ({ resources: [{ uri: "test://document", name: "Document" }] }));
        server.setRequestHandler(ReadResourceRequestSchema, async request => ({ contents: [{ uri: request.params.uri, text: "RESOURCE_TEXT", mimeType: "text/plain" }] }));
        server.setRequestHandler(CallToolRequestSchema, async (request, extra): Promise<CallToolResult> => {
          calls.push(request.params.name); const n = request.params.arguments?.n;
          if (typeof n !== "number") throw new Error("Expected n");
          switch (request.params.name) {
            case "double": return { content: [{ type: "text", text: `model:${n * 2}` }], structuredContent: { doubled: n * 2 } };
            case "fail": return { content: [{ type: "text", text: "reference failure" }], isError: true };
            case "bad": return { content: [], structuredContent: { doubled: "bad" } };
            case "nonjson": return { content: [], structuredContent: { invalid: Infinity } };
            case "image": return { content: [{ type: "image", data: "AA==", mimeType: "image/png" }] };
            case "plain": return { content: [{ type: "text", text: "plain" }], structuredContent: { n } };
            case "resource": return { content: [{ type: "resource_link", name: "Document", uri: "test://document" }, { type: "resource", resource: { uri: "test://embedded", text: "EMBEDDED_TEXT" } }], _meta: { "ui/resourceUri": "ui://example/app" } };
            case "slow": started.resolve(); await new Promise<void>(done => {
              if (extra.signal.aborted) done(); else extra.signal.addEventListener("abort", () => done(), { once: true });
            }); cancelled.resolve(); return { content: [{ type: "text", text: "MUST_NOT_PUBLISH" }] };
            default: throw new Error("Unknown tool");
          }
        });
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
        await server.connect(serverTransport); return clientTransport;
      },
      publish: async extension => { if (installed) registry.uninstall(installed); installed = extension; if (extension) registry.install(extension); },
    });
    registry.install(defineExtension({ name: "probe", tools: [defineTool({ name: "probe", description: "Nested native MCP call",
      parameters: obj({ target: str(), n: num() }), replay: "unsafe", async execute(args, api, context) {
        results.push(await api.executeTool(args.target, { n: args.n }, context)); return {};
      } })], hooks: [hook(ToolTask, { beforeTool(call) {
        if (call.name.startsWith("mcp__") && call.arguments.n === 13) return { block: "owner denied" }; return undefined;
      } })] }));
    const provider = fauxProvider({ tokensPerSecond: Infinity }), models = createModels(); models.setProvider(provider.provider);
    const storage = backend === "memory" ? new MemoryStorage() : await openNodeSqliteStorage(":memory:");
    const harness = await Harness.open(storage, { models, registry, settings: { retry: { maxRetries: 0 } } }, ctx);
    const root = await harness.root(ctx, { agent: { model: { provider: "faux", modelId: "faux-1" }, maxTurns: 4 } });
    async function run(target: string, n = 1, direct = false, args: JsonObject = { n }) {
      provider.setResponses([fauxAssistantMessage(fauxToolCall(direct ? target : "probe", direct ? args : { target, n }), { stopReason: "toolUse" }), fauxAssistantMessage("DONE")]);
      const submission = await root.submit({ type: "input", content: "Run MCP reference" }, ctx); await submission.wait(ctx); await root.waitForIdle(ctx);
    }
    try {
      await connection.reload(); expect(connection.snapshot().status).toBe("connected");
      await run("mcp__ref__double", 21); expect(results.at(-1)?.structuredOutput).toEqual({ doubled: 42 });
      await run("mcp__ref__double", 21, true);
      const entries = await root.entries({}, 100, undefined, ctx);
      expect(entries.items.flatMap(e => e.model ?? []).some(m => m.role === "toolResult" && m.toolName === "mcp__ref__double" && JSON.stringify(m.content).includes("model:42"))).toBe(true);
      await run("mcp__ref__double", -1); expect(results.at(-1)?.isError).toBe(true);
      await run("mcp__ref__double", 13); expect(results.at(-1)?.diagnostics.some(d => d.code === "blocked")).toBe(true);
      expect(calls).toEqual(["double", "double"]);
      for (const name of ["fail", "bad", "nonjson"]) { await run(`mcp__ref__${name}`); expect(results.at(-1)?.isError).toBe(true); }
      await run("mcp__ref__plain", 7); expect(results.at(-1)?.structuredOutput).toEqual({ n: 7 });
      await run("mcp__ref__image"); expect(results.at(-1)?.isError).toBe(false);
      expect(results.at(-1)?.structuredOutput).toEqual([{ type: "image", data: "AA==", mimeType: "image/png" }]);
      await run("mcp__ref__resource"); expect(JSON.stringify(results.at(-1)?.details)).toContain("ui://example/app");
      await run("mcp__ref__resources_read", 1, true, { uri: "test://document" });
      expect(JSON.stringify((await root.entries({}, 100, undefined, ctx)).items)).toContain("RESOURCE_TEXT");
      provider.setResponses([fauxAssistantMessage(fauxToolCall("mcp__ref__slow", { n: 1 }), { stopReason: "toolUse" }), fauxAssistantMessage("STOPPED")]);
      const pending = await root.submit({ type: "input", content: "Wait" }, ctx); await started.promise;
      enabled = false; const disabling = connection.disable(); await cancelled.promise; await disabling;
      await pending.wait(ctx); await root.waitForIdle(ctx);
      expect(JSON.stringify((await root.entries({}, 100, undefined, ctx)).items)).not.toContain("MUST_NOT_PUBLISH");
      const count = calls.length; await run("mcp__ref__double"); expect(calls.length).toBe(count);
      enabled = true; definitions = definitions.filter(d => d.name !== "double"); await server?.close(); await connection.reload();
      expect((await root.agent(ctx)).callable.some(t => t.name === "mcp__ref__double")).toBe(false);
    } finally { await connection.close(); await harness.close(ctx); await server?.close(); }
  });
});
