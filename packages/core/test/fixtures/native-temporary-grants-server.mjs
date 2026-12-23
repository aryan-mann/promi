// Real MCP server for the built native application workflow. No fake app host.
import { randomUUID, createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
const port = Number(process.env.PROMI_MCP_PORT), callersFile = process.env.PROMI_CALLERS_FILE, stateDir = process.env.PROMI_TOOL_STATE_DIR;
if (!port || !callersFile || !stateDir || !process.argv[2]) throw new Error("Missing temporary server environment/ceiling");
const ceiling = fs.realpathSync(process.argv[2]);
const uri = "promi://temporary-tool/config", key = "com.promi/temporary-tool-config";
const sessions = new Map();
const within = (root, file) => { const part = path.relative(root, file); return !path.isAbsolute(part) && part !== ".." && !part.startsWith(`..${path.sep}`); };
const callers = () => JSON.parse(fs.readFileSync(callersFile, "utf8"));
const append = value => fs.appendFileSync(path.join(stateDir, "ledger.jsonl"), `${JSON.stringify(value)}\n`);
append({ event: "start", pid: process.pid });
function config(extra) {
  const supplied = z.object({ root: z.string().min(1) }).strict().parse(extra._meta?.[key]);
  const root = fs.realpathSync(supplied.root);
  if (!within(ceiling, root) || !fs.statSync(root).isDirectory()) throw new Error("Per-child root exceeds approved server ceiling");
  return { root };
}
function identity(extra, token) {
  const who = callers()[token]; if (!who) throw new Error("Caller token revoked");
  return { ...who, grant_config: config(extra), token_digest: createHash("sha256").update(token).digest("hex"), server_pid: process.pid };
}
function makeServer(token, sessionSignal) {
  const server = new McpServer({ name: "native-grant-workflow", version: "1.0.0" });
  server.registerResource("child-config", uri, { mimeType: "application/json" }, async (_uri, extra) => ({ contents: [{ uri, mimeType: "application/json", text: JSON.stringify(config(extra)) }] }));
  server.registerTool("whoami", { inputSchema: { note: z.string().optional() } }, async ({ note }, extra) => {
    const value = { ...identity(extra, token), note: note ?? "" }; append({ event: "whoami", ...value });
    return { content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value };
  });
  server.registerTool("read", { inputSchema: { path: z.string() } }, async ({ path: requested }, extra) => {
    const who = identity(extra, token), file = fs.realpathSync(path.resolve(who.grant_config.root, requested));
    if (!within(who.grant_config.root, file)) throw new Error("File exceeds this child's immutable root");
    const text = fs.readFileSync(file, "utf8"); append({ event: "read", caller_id: who.caller_id, root: who.grant_config.root, file });
    return { content: [{ type: "text", text }], structuredContent: { text } };
  });
  server.registerTool("hold", { inputSchema: {} }, async (_args, extra) => {
    const who = identity(extra, token); append({ event: "hold-start", ...who });
    const signal = AbortSignal.any([sessionSignal, extra.signal]);
    try {
      await new Promise((resolve, reject) => {
        const abort = () => reject(signal.reason ?? new Error("cancelled"));
        if (signal.aborted) { abort(); return; }
        signal.addEventListener("abort", abort, { once: true });
        const timer = setTimeout(resolve, 60000);
        signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
      });
      append({ event: "hold-finished", caller_id: who.caller_id });
      return { content: [{ type: "text", text: "finished" }] };
    } catch (error) { append({ event: "hold-cancelled", caller_id: who.caller_id }); throw error; }
  });
  return server;
}
async function body(request) {
  const chunks = []; let bytes = 0;
  for await (const chunk of request) { bytes += chunk.length; if (bytes > 1024 * 1024) throw new Error("Request too large"); chunks.push(chunk); }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : undefined;
}
const listener = http.createServer(async (request, response) => {
  try {
    const token = String(request.headers["x-promi-token"] ?? "");
    if (!(token in callers())) { response.writeHead(401).end("Unknown caller"); return; }
    const input = request.method === "POST" ? await body(request) : undefined;
    const sessionId = request.headers["mcp-session-id"];
    let session = typeof sessionId === "string" ? sessions.get(sessionId) : undefined;
    if (session && session.token !== token) { response.writeHead(403).end("Session belongs to another caller"); return; }
    if (!session) {
      if (request.method !== "POST" || !isInitializeRequest(input)) { response.writeHead(400).end("Unknown session"); return; }
      const controller = new AbortController();
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => randomUUID(), onsessioninitialized: id => sessions.set(id, session) });
      const server = makeServer(token, controller.signal);
      session = { token, transport, server, controller };
      transport.onclose = () => { controller.abort(); if (transport.sessionId) sessions.delete(transport.sessionId); };
      await server.connect(transport);
    }
    await session.transport.handleRequest(request, response, input);
  } catch (error) { if (!response.headersSent) response.writeHead(500); response.end(String(error)); }
});
listener.listen(port, "127.0.0.1");
process.on("SIGTERM", () => {
  for (const session of sessions.values()) session.controller.abort();
  listener.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
});
