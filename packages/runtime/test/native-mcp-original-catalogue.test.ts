// UNVERIFIED. Copy to packages/runtime/test/ before running with its existing Vitest.
// Genuine SDK2 peers + native ToolTasks. NOT full application/private-owner evidence.
import { it, expect } from "vitest";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { Server } from "@modelcontextprotocol/server";
import { BACKGROUND_CONTEXT as bg } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxProvider, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { Harness, MemoryStorage, createRegistry, defineExtension, defineTool, type NestedToolExecutionResult } from "@earendil-works/pi-durable";
import { createNativeSdk2McpSource } from "../src/native-mcp-sdk2.js";

it("retains original prompt/schema/resource metadata and rejects undeclared wire dispatch", async () => {
  const server = new Server({ name: "original-catalogue", version: "1" }, { capabilities: { tools: {}, prompts: {}, resources: {} } });
  let promptCalls = 0, reads = 0, toolCalls = 0;
  server.setRequestHandler("tools/list", async () => ({ tools: [{ name: "echo", description: "ORIGINAL", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"], additionalProperties: false } }] }));
  server.setRequestHandler("tools/call", async () => { toolCalls++; return { content: [{ type: "text", text: "ORIGINAL_TOOL" }] }; });
  server.setRequestHandler("prompts/list", async () => ({ prompts: [{ name: "review", arguments: [{ name: "subject", required: true }] }] }));
  server.setRequestHandler("prompts/get", async request => { promptCalls++; return { messages: [{ role: "user", content: { type: "text", text: `REVIEW:${request.params.arguments?.subject}` } }] }; });
  server.setRequestHandler("resources/list", async () => ({ resources: [{ uri: "test://original", name: "Original" }] }));
  server.setRequestHandler("resources/read", async request => { reads++; return { contents: [{ uri: request.params.uri, text: "ORIGINAL_RESOURCE" }] }; });
  const [a,b] = InMemoryTransport.createLinkedPair(), client = new Client({ name: "native-catalogue", version: "1" });
  await server.connect(b); await client.connect(a);
  const tools = (await client.listTools()).tools, prompts = (await client.listPrompts()).prompts, resources = (await client.listResources()).resources;
  const lifetime = new AbortController();
  const source = createNativeSdk2McpSource({ id: "exact", client, tools, prompts, resourceCatalogue: resources, resources: true, signal: lifetime.signal,
    assertCurrent: () => lifetime.signal.throwIfAborted(), taskSignal: () => lifetime.signal, invoke: (_api,_ctx,work) => work(),
    call: (params,signal) => client.callTool(params,{signal}), read: (uri,signal) => client.readResource({uri},{signal}),
    list: (cursor,signal) => client.listResources(cursor === undefined ? {} : {cursor},{signal}),
    getPrompt: (name,args,signal) => client.getPrompt({name,arguments:args},{signal}),
  });
  // Mutate SDK-owned caller objects AFTER source admission. Neither tool schema,
  // original resource URI nor required prompt fields may silently follow them.
  tools[0]!.description = "MUTATED";
  tools[0]!.inputSchema.required = [];
  prompts[0]!.arguments = [];
  resources[0]!.uri = "test://successor";
  const promptName = source.nativePromptName("review"); if (!promptName) throw Error("Prompt not registered");
  const results: NestedToolExecutionResult[] = [], registry = createRegistry(); registry.install(source.extension);
  registry.install(defineExtension({ name: "probe", tools: [defineTool({ name: "probe", description: "Real nested dispatch", parameters: { type: "object", properties: {}, additionalProperties: false }, replay: "unsafe",
    async execute(_args,api,ctx) {
      results.push(await api.executeTool(promptName,{subject:"SAFE"},ctx));
      results.push(await api.executeTool(promptName,{subject:"SAFE",undeclared:"NO"},ctx));
      results.push(await api.executeTool(promptName,{},ctx));
      results.push(await api.executeTool("mcp__exact__resources_read",{uri:"test://successor"},ctx));
      results.push(await api.executeTool("mcp__exact__resources_read",{uri:"test://original"},ctx));
      results.push(await api.executeTool("mcp__exact__echo",{},ctx));
      results.push(await api.executeTool("mcp__exact__echo",{text:"SAFE"},ctx));
      return {};
    },
  })] }));
  const scripted = fauxProvider({ tokensPerSecond: Infinity }), models = createModels(); models.setProvider(scripted.provider);
  const harness = await Harness.open(new MemoryStorage(), {models,registry}, bg);
  try {
    const chat = await harness.root(bg,{agent:{model:{provider:"faux",modelId:"faux-1"}}});
    scripted.setResponses([fauxAssistantMessage(fauxToolCall("probe",{}),{stopReason:"toolUse"}),fauxAssistantMessage("DONE")]);
    await (await chat.submit({type:"input",content:"Run exact native catalogue"},bg)).wait(bg); await chat.waitForIdle(bg);
    expect(promptCalls).toBe(1); expect(reads).toBe(1); expect(toolCalls).toBe(1);
    expect(JSON.stringify(results[0])).toContain("REVIEW:SAFE");
    for (const index of [1,2,3,5]) expect(results[index]?.isError).toBe(true);
    expect(JSON.stringify(results[4])).toContain("ORIGINAL_RESOURCE");
    expect(source.extension.tools?.find(tool=>tool.name==="mcp__exact__echo")?.description).toBe("ORIGINAL");
  } finally { source.dispose(); await harness.close(bg); await client.close(); await server.close(); }
});
