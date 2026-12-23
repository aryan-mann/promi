// Synthetic network boundary only. Production loader, OAuth/PKCE, refresh and transport stay real.
import { appendFileSync } from "node:fs";
const evidence = process.env.PROMI_ANTHROPIC_EVIDENCE;
const record = value => appendFileSync(evidence, JSON.stringify(value) + "\n");
const original = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url === "https://platform.claude.com/v1/oauth/token") {
    const body = JSON.parse(init.body);
    record({ kind: "oauth", grant: body.grant_type,
      copyCode: body.redirect_uri === "https://platform.claude.com/oauth/code/callback",
      pkce: body.grant_type !== "authorization_code" || body.code_verifier === body.state });
    if (body.code === "fixture-failure") return new Response("PRIVATE-OAUTH-RESPONSE", { status: 400 });
    return Response.json({ access_token: "sk-ant-oat-fixture-only", refresh_token: "fixture-refresh-only",
      expires_in: body.grant_type === "authorization_code" ? 1 : 3600 });
  }
  if (url.startsWith("https://api.anthropic.com/v1/messages")) {
    const body = JSON.parse(init.body);
    record({ kind: "inference", body, oauth: new Headers(init.headers).get("authorization")?.startsWith("Bearer sk-ant-oat") ?? false });
    const base = { id: "msg_fixture", type: "message", role: "assistant", model: body.model,
      content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 20, output_tokens: 0 } };
    const events = [ ["message_start", { type: "message_start", message: base }],
      ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
      ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Synthetic Anthropic response" } }],
      ["content_block_stop", { type: "content_block_stop", index: 0 }],
      ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } }],
      ["message_stop", { type: "message_stop" }] ];
    const lastUser = body.messages.findLast(message => message.role === "user");
    const userText = typeof lastUser?.content === "string" ? lastUser.content : lastUser?.content?.filter(block => block.type === "text").map(block => block.text).join(" ") ?? "";
    const encode = ([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    if (userText.includes("cancel-fixture")) {
      return new Response(new ReadableStream({ start(controller) {
        controller.enqueue(new TextEncoder().encode(encode(events[0])));
        init.signal.addEventListener("abort", () => {
          record({ kind: "cancelled" });
          controller.error(new DOMException("Fixture aborted", "AbortError"));
        }, { once: true });
      } }), { headers: { "Content-Type": "text/event-stream" } });
    }
    const toolPath = userText.match(/tool-fixture (\S+)/)?.[1];
    if (toolPath) {
      const tool = body.tools.find(tool => tool.name.toLowerCase() === "read");
      if (!tool) throw new Error("Host read tool missing");
      events[1][1].content_block = { type: "tool_use", id: "tool_fixture", name: tool.name, input: {} };
      events[2][1].delta = { type: "input_json_delta", partial_json: JSON.stringify({ path: toolPath }) };
      events[4][1].delta.stop_reason = "tool_use";
    }
    return new Response(events.map(encode).join(""), { headers: { "Content-Type": "text/event-stream" } });
  }
  // No fixture may accidentally issue an external provider request.
  if (!url.startsWith("http://127.0.0.1") && !url.startsWith("http://localhost")) throw new Error("External network disabled in Anthropic fixture");
  return original(input, init);
};
