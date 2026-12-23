import { describe, expect, it } from "vitest";
import { NativeSseReflection } from "../src/core/vault/sse-reflection.js";

const SECRET = "fixture+value/with=nonASCIIé";
const delta = (content: unknown) => JSON.stringify({ choices: [{ delta: { content } }] });
const tool = (args: string, index = 0) => JSON.stringify({ choices: [{ delta: { tool_calls: [{ index, function: { arguments: args } }] } }] });

describe("Core-native decoded-channel recognizers (pure units, no transport/SDK claim)", () => {
  it.each([SECRET, encodeURIComponent(SECRET), new URLSearchParams([["k", SECRET]]).toString().slice(2), Buffer.from(SECRET).toString("base64")])("matches ordinary split encoding %s", value => {
    for (let i = 1; i < value.length; i++) {
      const check = new NativeSseReflection(SECRET);
      check.accept(delta(value.slice(0, i)));
      expect(check.ambiguous).toBe(true);
      expect(() => check.accept(delta(value.slice(i)))).toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
    }
  });
  it("does not concatenate unrelated JSON fields or separate text/thinking/tool channels", () => {
    const check = new NativeSseReflection(SECRET);
    const mid = Math.floor(SECRET.length / 2);
    check.accept(delta(SECRET.slice(0, mid)));
    check.accept(JSON.stringify({ choices: [{ delta: { reasoning_content: SECRET.slice(mid) } }] }));
    check.accept(tool(SECRET.slice(mid), 1));
    expect(() => check.accept(JSON.stringify({ metadata: [SECRET.slice(0, mid), SECRET.slice(mid)] }))).not.toThrow();
    check.accept(delta("!"));
    expect(check.ambiguous).toBe(false);
  });
  it("retains completions' text channel across intervening reasoning, but respects Mistral block boundaries", () => {
    for (const mistral of [false, true]) {
      const check = new NativeSseReflection(SECRET, mistral);
      check.accept(delta(SECRET.slice(0, 8)));
      if (mistral) check.accept(delta([{ type: "thinking", thinking: [{ text: "other" }] }]));
      else check.accept(JSON.stringify({ choices: [{ delta: { reasoning_content: "other" } }] }));
      if (mistral) expect(() => check.accept(delta(SECRET.slice(8)))).not.toThrow();
      else expect(() => check.accept(delta(SECRET.slice(8)))).toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
    }
  });
  it("decodes tool JSON unicode escapes even split inside an escape, without joining separate strings", () => {
    const encoded = [...SECRET].map(c => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`).join("");
    const check = new NativeSseReflection(SECRET);
    for (const c of `{"value":"${encoded}`.slice(0, -1)) check.accept(tool(c));
    expect(() => check.accept(tool(encoded.slice(-1) + '"}'))).toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
    const separate = new NativeSseReflection(SECRET);
    separate.accept(tool(JSON.stringify([SECRET.slice(0, 8), SECRET.slice(8)])));
    expect(separate.ambiguous).toBe(false);
  });
  it("tracks OpenRouter consecutive reasoning detail deltas and independent parallel tool indices", () => {
    const check = new NativeSseReflection(SECRET);
    check.accept(tool('{"value":"' + SECRET.slice(0, 8), 0));
    check.accept(tool('{"value":"not reflected"}', 1));
    expect(() => check.accept(tool(SECRET.slice(8) + '"}', 0))).toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
    for (const type of ["reasoning.text", "reasoning.summary"]) {
      const details = new NativeSseReflection(SECRET);
      const field = type === "reasoning.text" ? "text" : "summary";
      details.accept(JSON.stringify({ choices: [{ delta: { reasoning_details: [{ type, [field]: SECRET.slice(0, 8) }] } }] }));
      expect(() => details.accept(JSON.stringify({ choices: [{ delta: { reasoning_details: [{ type, [field]: SECRET.slice(8) }] } }] }))).toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
    }
  });
  it("seeds Anthropic text/thinking blocks and handles signature deltas without cross-block concatenation", () => {
    for (const type of ["text", "thinking"]) {
      const check = new NativeSseReflection(SECRET);
      check.accept(JSON.stringify({ type: "content_block_start", index: 0, content_block: { type, [type]: SECRET.slice(0, 8) } }));
      check.accept(JSON.stringify({ type: "content_block_delta", index: 1, delta: { type: `${type}_delta`, [type]: SECRET.slice(8) } }));
      expect(() => check.accept(JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: `${type}_delta`, [type]: SECRET.slice(8) } }))).toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
    }
  });
  it("uses Responses output item, not content part, as text channel and checks final item assembly", () => {
    const check = new NativeSseReflection(SECRET);
    check.accept(JSON.stringify({ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: SECRET.slice(0, 8) }));
    expect(() => check.accept(JSON.stringify({ type: "response.refusal.delta", output_index: 0, content_index: 1, delta: SECRET.slice(8) }))).toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
    const final = new NativeSseReflection(SECRET);
    expect(() => final.accept(JSON.stringify({ type: "response.output_item.done", output_index: 0, item: { type: "message", content: [
      { type: "output_text", text: SECRET.slice(0, 8) }, { type: "output_text", text: SECRET.slice(8) },
    ] } }))).toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
  });
  it("seeds Responses function/custom tool input from output_item.added", () => {
    for (const custom of [false, true]) {
      const check = new NativeSseReflection(SECRET);
      const first = custom ? SECRET.slice(0, 8) : '{"value":"' + SECRET.slice(0, 8);
      const rest = custom ? SECRET.slice(8) : SECRET.slice(8) + '"}';
      check.accept(JSON.stringify({ type: "response.output_item.added", output_index: 0,
        item: custom ? { type: "custom_tool_call", input: first } : { type: "function_call", arguments: first } }));
      expect(check.ambiguous).toBe(true);
      expect(() => check.accept(JSON.stringify({ type: custom ? "response.custom_tool_call_input.delta" : "response.function_call_arguments.delta", output_index: 0, delta: rest }))).toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
    }
  });
  it("bounds channel state rather than retaining arbitrary tool streams", () => {
    const check = new NativeSseReflection(SECRET);
    for (let i = 0; i < 256; i++) check.accept(tool("harmless", i));
    expect(() => check.accept(tool("harmless", 256))).toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
  });
});
