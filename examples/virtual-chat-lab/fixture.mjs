import { createServer } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";

// A real Codex CLI is under test, not inference. Never log request bodies or turn a prompt into instructions.
export async function scriptedResponses() {
  const requests = [];
  const server = createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/v1/models")
      return res.writeHead(200, { "content-type": "application/json" }).end('{"models":[]}');
    if (req.method !== "POST" || req.url !== "/v1/responses") return res.writeHead(404).end();
    let raw = "";
    for await (const block of req) {
      raw += block;
      if (raw.length > 2000000) return res.writeHead(413).end();
    }
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      return res.writeHead(400).end();
    }
    const recent = JSON.stringify(body.input?.at(-1) ?? "");
    const match = recent.includes("Check the terminal link");
    if (body.text?.format?.type !== "json_schema") requests.push(match);
    const text =
      body.text?.format?.type === "json_schema"
        ? JSON.stringify({ title: "Terminal connection" })
        : match
          ? "Link confirmed. Your message reached the Codex pane."
          : "Local test reply.";
    const id = `resp_${randomUUID()}`;
    const item = {
      id: `msg_${randomUUID()}`,
      type: "message",
      role: "assistant",
      status: "in_progress",
      content: [],
    };
    const part = { type: "output_text", annotations: [], text: "" };
    const response = {
      id,
      created_at: Math.floor(Date.now() / 1000),
      model: body.model,
      object: "response",
      status: "in_progress",
      output: [],
    };
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
    let n = 0;
    const emit = (kind, data) => {
      const type = "response." + kind;
      res.write(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: n++, ...data })}\n\n`);
    };
    emit("created", { response });
    emit("in_progress", { response });
    emit("output_item.added", { output_index: 0, item });
    const at = { output_index: 0, item_id: item.id, content_index: 0 };
    emit("content_part.added", { ...at, part });
    emit("output_text.delta", { ...at, delta: text });
    emit("output_text.done", { ...at, text });
    part.text = text;
    item.content = [part];
    item.status = "completed";
    emit("content_part.done", { ...at, part });
    emit("output_item.done", { output_index: 0, item });
    emit("completed", {
      response: {
        ...response,
        status: "completed",
        output: [item],
        usage: { input_tokens: 20, output_tokens: 10, total_tokens: 30 },
      },
    });
    res.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    port: server.address().port,
    requests,
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}
