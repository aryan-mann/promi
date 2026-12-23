// Minimal temporary tool server that follows Promi's server contract, for tests.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

const port = Number(process.env.PROMI_MCP_PORT);
const callersFile = process.env.PROMI_CALLERS_FILE;
const stateDir = process.env.PROMI_TOOL_STATE_DIR;
if (!port || !callersFile || !stateDir) {
  console.error("PROMI_MCP_PORT, PROMI_CALLERS_FILE, and PROMI_TOOL_STATE_DIR are required");
  process.exit(2);
}
if (process.env.TEMPORARY_TOOL_FIXTURE_FAIL === "1") {
  console.error("fixture configured to fail at startup");
  process.exit(3);
}
fs.writeFileSync(path.join(stateDir, "pid"), String(process.pid));
fs.appendFileSync(path.join(stateDir, "starts"), "start\n");

const callers = () => JSON.parse(fs.readFileSync(callersFile, "utf8"));
const CONFIG_URI = "promi://temporary-tool/config";
const CONFIG_META_KEY = "com.promi/temporary-tool-config";

function grantConfig(extra) {
  const config = extra._meta?.[CONFIG_META_KEY];
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error("config must be an object");
  }
  if (typeof config.root !== "string" || config.root.length === 0) {
    throw new Error("config.root must be a non-empty string");
  }
  return config;
}

function makeServer() {
  const server = new McpServer({ name: "fixture", version: "1.0.0" });
  if (process.env.TEMPORARY_TOOL_FIXTURE_NO_CONFIG !== "1") {
    const renderConfig = (extra) => ({
      contents: [
        {
          uri: CONFIG_URI,
          mimeType: "application/json",
          text: JSON.stringify(grantConfig(extra)),
        },
      ],
    });
    if (process.env.TEMPORARY_TOOL_FIXTURE_CONFIG_TEMPLATE === "1") {
      server.registerResource(
        "promi-temporary-tool-config",
        new ResourceTemplate(CONFIG_URI, { list: undefined }),
        { mimeType: "application/json" },
        async (_uri, _variables, extra) => renderConfig(extra),
      );
    } else {
      server.registerResource(
        "promi-temporary-tool-config",
        CONFIG_URI,
        { mimeType: "application/json" },
        async (_uri, extra) => renderConfig(extra),
      );
    }
  }
  server.registerTool(
    "whoami",
    { description: "Return the caller identity.", inputSchema: { note: z.string().optional() } },
    async ({ note }, extra) => {
      const who = callers()[String(extra.requestInfo?.headers["x-promi-token"] ?? "")];
      const result = {
        ...who,
        note: note ?? null,
        server_pid: process.pid,
        grant_config: extra._meta?.[CONFIG_META_KEY] ?? null,
      };
      return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
    },
  );
  server.registerTool(
    "fail",
    { description: "Always reports a tool error.", inputSchema: {} },
    async () => ({ isError: true, content: [{ type: "text", text: "fixture failure" }] }),
  );
  server.registerTool(
    "slow",
    { description: "Report progress, then finish.", inputSchema: { steps: z.number().int().min(1).max(10) } },
    async ({ steps }, extra) => {
      for (let step = 1; step <= steps; step++) {
        const token = extra._meta?.progressToken;
        if (token !== undefined) {
          await extra.sendNotification({
            method: "notifications/progress",
            params: { progressToken: token, progress: step, total: steps, message: `step ${step}` },
          });
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return { content: [{ type: "text", text: `finished ${steps} steps` }] };
    },
  );
  return server;
}

async function readBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : undefined;
}

const sessions = new Map();
http
  .createServer(async (request, response) => {
    const token = String(request.headers["x-promi-token"] ?? "");
    if (!(token in callers())) {
      response.writeHead(401).end("unknown caller token");
      return;
    }
    const body = request.method === "POST" ? await readBody(request) : undefined;
    const sessionId = request.headers["mcp-session-id"];
    let transport = typeof sessionId === "string" ? sessions.get(sessionId) : undefined;
    if (!transport) {
      if (request.method !== "POST" || !isInitializeRequest(body)) {
        response.writeHead(400).end("missing or unknown session");
        return;
      }
      const created = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id) => sessions.set(id, created),
      });
      created.onclose = () => {
        if (created.sessionId) sessions.delete(created.sessionId);
      };
      await makeServer().connect(created);
      transport = created;
    }
    await transport.handleRequest(request, response, body);
  })
  .listen(port, "127.0.0.1");
