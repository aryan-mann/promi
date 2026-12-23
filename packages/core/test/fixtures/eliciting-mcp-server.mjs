// Both protocol revisions expose the same tool. The legacy HTTP server holds its
// original POST open while the modern stdio server returns an input_required result.
import { createServer } from "node:http";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { text } from "node:stream/consumers";

const tools = [{ name: "ask", description: "Choose a calendar", inputSchema: { type: "object",
  properties: { label: { type: "string" } }, required: ["label"] } }];
const form = label => ({ method: "elicitation/create", params: { mode: "form", message: `Calendar for ${label}?`,
  requestedSchema: { type: "object", required: label === "stdio" ? ["calendar", "reminder"] : ["calendar"], properties: { calendar: label === "free-text" ?
    { type: "string" } : { type: "string", title: "Calendar", enum: ["Work", "Personal"] },
    ...(label === "stdio" ? { reminder: { type: "boolean", title: "Add reminder?" } } : {}) } } } });
const finished = (label, reply) => ({ content: [{ type: "text", text: `${label} ${reply.action} ${reply.content?.calendar ?? ""}`.trim() }] });
const rpc = (id, result) => ({ jsonrpc: "2.0", id, result });
const emit = (stream, message) => stream.write(`event: message\ndata: ${JSON.stringify(message)}\n\n`);

export async function legacyServer() {
  const pending = new Map(), replies = [], capabilities = [];
  let next = 0, notifications;
  const server = createServer(async (req, res) => {
    if (req.method === "GET") {
      res.writeHead(200, { "content-type": "text/event-stream" }); res.flushHeaders(); notifications = res; return;
    }
    if (req.method !== "POST") { res.writeHead(405).end(); return; }
    const msg = JSON.parse(await text(req));
    if (msg.id === undefined) { res.writeHead(202).end(); return; }
    if (!msg.method) {
      const leg = pending.get(msg.id);
      if (leg) {
        pending.delete(msg.id);
        const result = msg.result ?? { action: "error" };
        replies.push({ label: leg.label, action: result.action, value: result.content?.calendar });
        emit(leg.stream, rpc(leg.id, finished(leg.label, result))); leg.stream.end();
      } else replies.push({ label: msg.id, action: msg.result?.action });
      res.writeHead(202).end(); return;
    }
    if (msg.method === "initialize") capabilities.push(msg.params.capabilities);
    if (msg.method === "tools/call") {
      const label = msg.params.arguments.label, id = `ask-${++next}`;
      pending.set(id, { id: msg.id, stream: res, label });
      res.writeHead(200, { "content-type": "text/event-stream" });
      emit(res, { jsonrpc: "2.0", id, ...form(label) }); return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    const result = msg.method === "initialize" ? { protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "calendar", version: "1" } }
      : msg.method === "tools/list" ? { tools } : {};
    res.end(JSON.stringify(rpc(msg.id, result)));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  return { url: `http://127.0.0.1:${server.address().port}/mcp`, replies, capabilities,
    unsolicited() { emit(notifications, { jsonrpc: "2.0", id: "orphan", ...form("orphan") }); },
    close() { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); } };
}

if (process.argv.includes("--modern-stdio")) {
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) continue;
    let result;
    if (method === "server/discover") {
      result = { supportedVersions: ["2026-07-28"], capabilities: { tools: {} }, _meta: {
        "io.modelcontextprotocol/serverInfo": { name: "calendar", version: "1" } } };
    } else if (method === "tools/list") result = { tools };
    else if (method === "tools/call") {
      const label = params.arguments.label;
      if (params.inputResponses && (params.requestState !== label || params.inputResponses.question.content?.reminder !== true)) {
        throw new Error("Expected the original request state and a boolean answer");
      }
      result = params.inputResponses ? finished(label, params.inputResponses.question) :
        { resultType: "input_required", inputRequests: { question: form(label) }, requestState: label };
    } else result = {};
    process.stdout.write(JSON.stringify(rpc(id, { resultType: "complete", ttlMs: 0, cacheScope: "private", ...result })) + "\n");
  }
}
