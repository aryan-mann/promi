import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import { nativeMcpNamespace } from "../../src/core/system/mcp/connections.js";

// A local OpenAI-compatible endpoint lets every independently launched core use
// its ordinary models.json loader, credentials, streaming client and lifecycle gate.
export async function startLifecycleModel(serverName: string) {
  const held = new Set<ServerResponse>();
  function reply(response: ServerResponse, delta: object, reason: "stop" | "tool_calls") {
    const chunk = (delta: object, finish_reason: string | null) => JSON.stringify({
      id: "completion", object: "chat.completion.chunk", model: "scripted",
      choices: [{ index: 0, delta, finish_reason }],
    });
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(`data: ${chunk(delta, null)}\n\ndata: ${chunk({}, reason)}\n\ndata: [DONE]\n\n`);
  }
  const server = createServer(async (request, response) => {
    if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
      response.writeHead(404).end(); return;
    }
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(part);
    const { messages } = JSON.parse(Buffer.concat(parts).toString());
    const last = messages.at(-1);
    if (last?.role === "user" && JSON.stringify(last.content).includes("LIFECYCLE_HOLD parent")) {
      held.add(response);
      response.once("close", () => held.delete(response));
    } else if (last?.role === "user" && JSON.stringify(last.content).includes("MCP ECHO E2E")) {
      const tool = `mcp__${nativeMcpNamespace(serverName)}__echo`;
      reply(response, { tool_calls: [{ index: 0, id: "supervised-echo", type: "function",
        function: { name: "codemode", arguments: JSON.stringify({ code: `console.log(await tools.${tool}({text: "supervised"}));` }) } }] }, "tool_calls");
    } else {
      reply(response, { content: "Replicated response." }, "stop");
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing fixture model address");
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    active: () => held.size,
    release() { for (const response of held) reply(response, { content: "Replicated response." }, "stop"); held.clear(); },
    async close() {
      const closed = once(server, "close");
      server.close(); server.closeAllConnections(); await closed;
    },
  };
}
