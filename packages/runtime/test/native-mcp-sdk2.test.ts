import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { Server } from "@modelcontextprotocol/server";
import { BACKGROUND_CONTEXT as bg } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxProvider, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, defineExtension, defineTool, Harness, hook, MemoryStorage, ToolTask, type NestedToolExecutionResult, type ToolExecutionResult } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { createNativeSdk2McpSource } from "../src/native-mcp-sdk2.js";
it("uses the genuine connected SDK2 Client for nested tools/resources and stops a revoked source", async () => {
  const server = new Server({ name: "sdk2-reference", version: "1" }, { capabilities: { tools: {}, resources: {} } });
  let calls = 0;
  const tool = { name: "echo", inputSchema: { type: "object" as const, properties: { value: { type: "string" } }, required: ["value"], additionalProperties: false } };
  const longName = "vendor.namespace_a_tool_name_longer_than_thirty_six_characters";
  server.setRequestHandler("tools/list", async () => ({ tools: [tool, { ...tool, name: longName }] }));
  server.setRequestHandler("tools/call", async request => { calls++; return { content: [{ type: "text", text: `SDK2:${request.params.arguments?.value}` }], structuredContent: { ok: true } }; });
  server.setRequestHandler("resources/list", async () => ({ resources: [{ uri: "test://sdk2", name: "SDK2 resource" }] }));
  server.setRequestHandler("resources/read", async request => ({ contents: [{ uri: request.params.uri, text: "SDK2_RESOURCE_MARKER" }] }));
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "native-reference", version: "1" });
  await server.connect(b); await client.connect(a);
  const listed = await client.listTools(), lifetime = new AbortController();
  const source = createNativeSdk2McpSource({ id: "ref", client, tools: listed.tools, signal: lifetime.signal, resources: true,
    assertCurrent() { lifetime.signal.throwIfAborted(); }, taskSignal: () => lifetime.signal,
    invoke: (_api, _ctx, work) => work(),
    call: (params, signal) => client.callTool(params, { signal }), read: (uri, signal) => client.readResource({ uri }, { signal }), list: (cursor, signal) => client.listResources(cursor === undefined ? {} : { cursor }, { signal }),
  });
  const results: NestedToolExecutionResult[] = [], registry = createRegistry(); registry.install(source.extension);
  registry.install(defineExtension({ name: "probe", tools: [defineTool({ name: "probe", description: "Exercise real native nested SDK2 protocol operations", parameters: { type: "object", properties: {}, additionalProperties: false }, replay: "unsafe",
    async execute(_args, api, ctx) { results.push(await api.executeTool("mcp__ref__echo", { value: "NATIVE" }, ctx)); results.push(await api.executeTool("mcp__ref__resources_read", { uri: "test://sdk2" }, ctx)); const long = source.nativeName(longName); if (!long) throw new Error("Long tool missing"); results.push(await api.executeTool(long, { value: "LONG" }, ctx)); return {}; },
  })] }));
  const scripted = fauxProvider({ tokensPerSecond: Infinity }), models = createModels(); models.setProvider(scripted.provider);
  const harness = await Harness.open(new MemoryStorage(), { models, registry }, bg);
  const chat = await harness.root(bg, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
  async function run() { scripted.setResponses([fauxAssistantMessage(fauxToolCall("probe", {}), { stopReason: "toolUse" }), fauxAssistantMessage("DONE")]); await (await chat.submit({ type: "input", content: "Use SDK2 reference" }, bg)).wait(bg); await chat.waitForIdle(bg); }
  try {
    await run(); expect(calls).toBe(2); expect(source.nativeName(longName)!.length).toBeLessThanOrEqual(64); expect(source.originalName(source.nativeName(longName)!)).toBe(longName); expect(results[0]?.structuredOutput).toEqual({ ok: true }); expect(JSON.stringify(results[1])).toContain("SDK2_RESOURCE_MARKER");
    lifetime.abort(); await run(); expect(calls).toBe(2); expect(results.at(-1)?.isError).toBe(true);
  } finally { source.dispose(); await harness.close(bg); await client.close(); await server.close(); }
});

it.each(["legacy", "prepared", "canvas"] as const)("keeps large MCP results and optional offers independent in %s mode", async (mode) => {
  const cwd = await mkdtemp(join(tmpdir(), "promi-native-mcp-results-"));
  const server = new Server({ name: "large-result", version: "1" }, { capabilities: { tools: {}, resources: {} } });
  const large = "☃".repeat(90_000) + "FULL_RESULT_TAIL";
  const response = { content: [{ type: "text" as const, text: large }], structuredContent: { summary: "Small structured value" } };
  const resource = { contents: [{ uri: "test://large", text: large }] };
  server.setRequestHandler("tools/list", async () => ({ tools: [{
    name: "open", inputSchema: { type: "object" }, _meta: { ui: { resourceUri: "ui://reference/large" } },
  }] }));
  server.setRequestHandler("tools/call", async () => response);
  server.setRequestHandler("resources/read", async () => resource);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "native-reference", version: "1" });
  await server.connect(b);
  await client.connect(a);
  const lifetime = new AbortController();
  let offerResult: unknown, offerSignal: AbortSignal | undefined;
  const waiting = Promise.withResolvers<void>();
  const waitForAnswer = async (result: unknown) => { offerResult = result; await waiting.promise; };
  const source = createNativeSdk2McpSource({
    id: "large", client, tools: (await client.listTools()).tools, resources: true, signal: lifetime.signal,
    assertCurrent: () => lifetime.signal.throwIfAborted(), taskSignal: () => lifetime.signal,
    invoke: (_api, _ctx, work) => work(),
    call: (params, signal) => client.callTool(params, { signal }),
    read: (uri, signal) => client.readResource({ uri }, { signal }),
    list: (cursor, signal) => client.listResources(cursor === undefined ? {} : { cursor }, { signal }),
    ...(mode === "legacy" ? { present: (_tool, _args, result) => waitForAnswer(result) }
      : mode === "prepared" ? {
        preparePresentation: async (_tool, _args, result) => async (signal) => { offerSignal = signal; await waitForAnswer(result); },
      } : { retainCanvasResult: async () => true }),
  });
  const results: NestedToolExecutionResult[] = [];
  const modelOutputs: ToolExecutionResult["output"][] = [];
  const registry = createRegistry();
  registry.install(source.extension);
  registry.install(defineExtension({ name: "large.probe", tools: [defineTool({
    name: "probe", description: "Exercise the native MCP result path", parameters: { type: "object" }, replay: "unsafe",
    async execute(_args, api, ctx) {
      results.push(await api.executeTool("mcp__large__open", {}, ctx));
      results.push(await api.executeTool("mcp__large__resources_read", { uri: "test://large" }, ctx));
      return {};
    },
  })], hooks: [hook(ToolTask, {
    afterTool(call, result) {
      if (call.name.startsWith("mcp__large__")) modelOutputs.push(result.output);
      return undefined;
    },
  })] }));
  const scripted = fauxProvider({ tokensPerSecond: Infinity }), models = createModels();
  models.setProvider(scripted.provider);
  const harness = await Harness.open(new MemoryStorage(), { models, registry,
    ...(mode === "canvas" ? {} : { env: () => new NodeExecutionEnv({ cwd }) }),
  }, bg);
  try {
    const chat = await harness.root(bg, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
    scripted.setResponses([fauxAssistantMessage(fauxToolCall("probe", {}), { stopReason: "toolUse" }), fauxAssistantMessage("DONE")]);
    await (await chat.submit({ type: "input", content: "Run the large MCP tool" }, bg)).wait(bg);
    expect(offerResult).toEqual(mode === "canvas" ? undefined : response);
    expect(results).toHaveLength(2);
    for (const [index, result] of results.entries()) {
      const details = result.details;
      if (!details || typeof details !== "object" || Array.isArray(details)) throw new Error("Missing MCP result details");
      expect(result.isError).toBe(false);
      if (mode === "canvas") {
        expect(details.mcp).toEqual(index === 0 ? response : resource);
        expect(details.mcpResultPath).toBeUndefined();
        expect(modelOutputs[index]).toEqual([{ type: "text", text: "[Full MCP response delivered to the canvas app]" }]);
        continue;
      }
      if (typeof details.mcpResultPath !== "string") throw new Error("Missing MCP spill file");
      try {
        expect(modelOutputs[index]).toEqual([{ type: "text", text: `[Full MCP response retained as JSON: ${details.mcpResultPath}]` }]);
        expect(JSON.parse(await readFile(details.mcpResultPath, "utf8"))).toEqual(index === 0 ? response : resource);
        expect(result.structuredOutput).toEqual(index === 0 ? response.structuredContent : { mcpResultPath: details.mcpResultPath });
      } finally { await rm(details.mcpResultPath, { force: true }); }
    }
    source.dispose();
    if (mode === "prepared") expect(offerSignal?.aborted).toBe(true);
    if (mode !== "canvas") waiting.reject(new Error("Optional view no longer available"));
  } finally { waiting.resolve(); source.dispose(); await harness.close(bg); await client.close(); await server.close(); await rm(cwd, { recursive: true, force: true }); }
});
