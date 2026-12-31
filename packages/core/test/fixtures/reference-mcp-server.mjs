// Reference MCP server for core E2E. Every executed call is recorded in REFERENCE_MCP_CALLS.
// stdio by default; with REFERENCE_MCP_HTTP_PORT_FILE it serves stateless Streamable HTTP on
// 127.0.0.1 and writes the chosen port to that file.
import { appendFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

const callsFile = process.env.REFERENCE_MCP_CALLS;
if (!callsFile) {
  console.error("REFERENCE_MCP_CALLS is required");
  process.exit(2);
}
const record = (tool, text) => appendFileSync(callsFile, `${JSON.stringify({ tool, text })}\n`);

function referenceServer() {
  const server = new McpServer({ name: "reference", version: "1.0.0" });
  server.registerTool("echo", {
    description: "Echo text back from the reference MCP server",
    inputSchema: { text: z.string() },
  }, async ({ text }) => {
    record("echo", text);
    if (text === "NESTED_RESULT") {
      const nested = "[".repeat(40) + "0" + "]".repeat(40);
      return { content: [{ type: "text", text: `REFERENCE_ECHO:${text}` }, { type: "text", text: nested }],
        _meta: { rows: Array(20_001).fill(0) } };
    }
    return { content: [{ type: "text", text: `REFERENCE_ECHO:${text}` }] };
  });

  server.registerTool("structured", {
    description: "Return a structured reference value",
    inputSchema: { n: z.number() },
    outputSchema: { doubled: z.number(), label: z.string() },
  }, async ({ n }) => {
    record("structured", `STRUCTURED:${n}`);
    const value = { doubled: n * 2, label: "reference" };
    return { content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value };
  });

  server.registerTool("fail", {
    description: "Always report a tool error",
    inputSchema: {},
  }, async () => ({ isError: true, content: [{ type: "text", text: "REFERENCE_TOOL_ERROR" }] }));

  server.registerResource("notes", "ref://notes", { description: "Reference notes", mimeType: "text/plain" }, async (uri) => ({
    contents: [{ uri: uri.href, mimeType: "text/plain", text: "REFERENCE_NOTES_CONTENT" }],
  }));

  server.registerPrompt("greet", {
    description: "Greet someone",
    argsSchema: { name: z.string() },
  }, async ({ name }) => ({
    messages: [{ role: "user", content: { type: "text", text: `REFERENCE_PROMPT_GREETING:${name}` } }],
  }));

  server.registerTool("ask", { description: "Ask the user for a color through MCP elicitation", inputSchema: {} }, async () => {
    const result = await server.server.elicitInput({
      message: "Pick a color",
      requestedSchema: { type: "object", properties: { color: { type: "string", title: "Color" } }, required: ["color"] },
    });
    return { content: [{ type: "text", text: `ELICITED:${result.action}:${result.content?.color ?? ""}` }] };
  });

  server.registerTool("sample", { description: "Ask the client's model for a completion through MCP sampling", inputSchema: {} }, async () => {
    const result = await server.server.createMessage({
      messages: [{ role: "user", content: { type: "text", text: "SAMPLING E2E" } }],
      maxTokens: 50,
    });
    const text = result.content?.type === "text" ? result.content.text : JSON.stringify(result.content);
    return { content: [{ type: "text", text: `SAMPLED:${result.model}:${text}` }] };
  });

  server.registerTool("slow", { description: "Wait until cancelled", inputSchema: {} }, async (_args, extra) => {
    record("slow", "SLOW_STARTED");
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 30_000);
      extra.signal.addEventListener("abort", () => {
        clearTimeout(timer);
        record("slow", "SLOW_CANCELLED");
        resolve(undefined);
      }, { once: true });
    });
    return { content: [{ type: "text", text: "SLOW_FINISHED" }] };
  });

  // A self-contained MCP App that displays the exact call received from the host.
  const appMime = "text/html;profile=mcp-app";
  server.registerResource("app", "ui://ref/app", { description: "Reference app", mimeType: appMime }, async (uri) => ({
    contents: [{ uri: uri.href, mimeType: appMime, text: `<!doctype html><title>Reference app</title>
      <details><summary>Show details</summary><p id="input"></p><p id="result"></p></details>
      <script>
        addEventListener("message", event => {
          if (event.source !== parent) return;
          const msg = event.data;
          if (msg.id === 1 && msg.result) parent.postMessage({jsonrpc:"2.0",method:"ui/notifications/initialized",params:{}}, "*");
          if (msg.method === "ui/notifications/tool-input") document.querySelector("#input").textContent = msg.params.arguments.text;
          if (msg.method === "ui/notifications/tool-result") document.querySelector("#result").textContent = msg.params.content[0].text;
        });
        parent.postMessage({jsonrpc:"2.0",id:1,method:"ui/initialize",params:{protocolVersion:"2026-01-26",appInfo:{name:"Reference app",version:"1"},appCapabilities:{}}}, "*");
      </script>` }],
  }));
  server.registerTool("app", {
    description: "Open the reference MCP App",
    inputSchema: { text: z.string().optional() },
    _meta: { ui: { resourceUri: "ui://ref/app" } },
  }, async ({ text }) => {
    record("app", text);
    return { content: [{ type: "text", text: "REFERENCE_APP_OPENED" }], structuredContent: { label: text ?? "" } };
  });
  server.registerTool("app-only", {
    description: "Private app interaction", inputSchema: {}, _meta: { ui: { visibility: ["app"] } },
  }, async () => {
    record("app-only", "APP_ONLY_CALLED");
    return { content: [{ type: "text", text: "APP_ONLY_CALLED" }] };
  });
  server.registerTool("model-only", {
    description: "Private model interaction", inputSchema: {}, _meta: { ui: { visibility: ["model"] } },
  }, async () => {
    record("model-only", "MODEL_ONLY_CALLED");
    return { content: [] };
  });
  if (process.env.REFERENCE_MCP_HTTP_PORT_FILE) {
    server.registerTool("other-server", { description: "A tool on a different server", inputSchema: {} }, async () => {
      record("other-server", "OTHER_SERVER_CALLED");
      return { content: [] };
    });
  }

  // Registering a tool after connection makes the server send `notifications/tools/list_changed`.
  server.registerTool("grow", { description: "Add the `late` tool at runtime", inputSchema: {} }, async () => {
    server.registerTool("late", { description: "A tool added after connection", inputSchema: {} }, async () => {
      record("late", "LATE_CALLED");
      return { content: [{ type: "text", text: "REFERENCE_LATE_TOOL" }] };
    });
    return { content: [{ type: "text", text: "GREW" }] };
  });
  return server;
}

const portFile = process.env.REFERENCE_MCP_HTTP_PORT_FILE;
if (portFile) {
  const oauth = process.env.REFERENCE_MCP_OAUTH ? (await import("./reference-mcp-oauth.mjs")).referenceOAuth() : undefined;
  const http = createServer(async (request, response) => {
    if (oauth && await oauth(request, response)) return;
    // Stateless Streamable HTTP: one server and transport per request.
    const server = referenceServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    response.on("close", () => { void transport.close(); void server.close(); });
    await server.connect(transport);
    await transport.handleRequest(request, response);
  });
  http.listen(0, "127.0.0.1", () => writeFileSync(portFile, String(http.address().port)));
} else {
  if (process.env.REFERENCE_MCP_PIDS) appendFileSync(process.env.REFERENCE_MCP_PIDS, `${process.pid}\n`);
  await referenceServer().connect(new StdioServerTransport());
}
