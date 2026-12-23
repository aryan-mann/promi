// UNRUN. Real native Harness/Models/provider HTTP adapters; no private/Vault claim.
import { afterEach, describe, expect, it, vi } from "vitest";
import { builtinProviders, createModels, fauxProvider, fauxAssistantMessage, fauxToolCall } from "@promi/runtime/models";
import { Harness, MemoryStorage, context, createRegistry } from "@promi/runtime/native";
import { createNativeWebSearch } from "../../built-in-plugins/pi-web-search/com.promi/tools/search.ts";
import { NativeWebObservation } from "../../built-in-plugins/pi-web-search/com.promi/tools/observe.ts";
import { formatUrlContextResult } from "../../built-in-plugins/pi-web-search/com.promi/tools/format.ts";
import { getProviderKind, getSearchDialect } from "../../built-in-plugins/pi-web-search/com.promi/tools/config.ts";
const bg = context.BACKGROUND_CONTEXT;
const sse = (events: unknown[]) => new Response(events.map(data => `data: ${JSON.stringify(data)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
afterEach(() => vi.unstubAllGlobals());
function anthropic() { return [
  { type: "message_start", message: { id: "msg", type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 1, output_tokens: 0 } } },
  { type: "content_block_start", index: 0, content_block: { type: "server_tool_use", id: "search", name: "web_search", input: { query: "native" } } },
  { type: "content_block_start", index: 1, content_block: { type: "web_search_tool_result", tool_use_id: "search", content: [{ type: "web_search_result", title: "Source", url: "https://example.test/source?utm_source=fixture", page_age: null }] } },
  { type: "content_block_start", index: 2, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 2, delta: { type: "text_delta", text: "NATIVE_WEB_MARKER" } },
  { type: "content_block_delta", index: 2, delta: { type: "citations_delta", citation: { type: "web_search_result_location", url: "https://example.test/source", title: "Source", cited_text: "NATIVE_WEB_MARKER" } } },
  { type: "content_block_stop", index: 2 }, { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } }, { type: "message_stop" },
]; }
describe("retained 1.7 independent/provider semantics", () => {
  it.each(["google", "openai", "xai", "anthropic", "deepseek"])("executes %s through the actual native SDK adapter", async id => {
    const target = builtinProviders().find(p => p.id === id); if (!target) throw new Error(`Missing native provider ${id}`);
    const selected = target.getModels().find(m => (id === "google" ? m.api === "google-generative-ai" : id === "anthropic" ? m.api === "anthropic-messages" : id === "deepseek" ? m.api === "openai-completions" : m.api === "openai-responses") && !m.id.includes("image")); if (!selected) throw new Error(`No native search model ${id}`);
    const requests: Request[] = [], bodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", async (value: string | URL | Request, init?: RequestInit) => {
      const request = new Request(value, init); requests.push(request); bodies.push(JSON.parse(await request.text()));
      if (id === "google") return sse([{ candidates: [{ content: { role: "model", parts: [{ text: "NATIVE_WEB_MARKER" }] }, finishReason: "STOP", groundingMetadata: { webSearchQueries: ["native"], groundingChunks: [{ web: { title: "Source", uri: "https://example.test/source" } }], groundingSupports: [{ segment: { text: "NATIVE_WEB_MARKER", endIndex: 17 }, groundingChunkIndices: [0] }] } }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 } }]);
      // Anthropic's SDK dispatches by SSE event name, not the JSON type alone.
      if (id === "anthropic") return new Response(anthropic().map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
      if (id === "deepseek") return sse(anthropic());
      return sse([{ type: "response.output_text.delta", delta: "NATIVE_WEB_MARKER" }, { type: "response.output_item.done", item: { type: "web_search_call", id: "s", status: "completed", action: { type: "search", queries: ["native"], sources: [{ url: "https://example.test/source", title: "Source" }] } } }, { type: "response.output_text.annotation.added", annotation: { type: "url_citation", url: "https://example.test/source", title: "Source", end_index: 17 } }, { type: "response.completed", response: { id: "r", status: "completed", model: selected.id, output: [], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } }]);
    });
    const models = createModels({ authContext: { env: async name => ["GEMINI_API_KEY", "OPENAI_API_KEY", "XAI_API_KEY", "ANTHROPIC_API_KEY", "DEEPSEEK_API_KEY"].includes(name) ? "scratch-fixture-not-an-account" : undefined, fileExists: async () => false } });
    models.setProvider(target); const driver = fauxProvider({ tokensPerSecond: Infinity }); models.setProvider(driver.provider);
    let revoked = false; const registry = createRegistry(); registry.install(createNativeWebSearch({ readConfig: async () => ({ status: "configured", path: "fixture.json", provider: id, modelId: selected.id }), authorize: async () => {}, readUrl: () => "off", assertCurrent() { if (revoked) throw new Error("Revoked"); } }));
    const harness = await Harness.open(new MemoryStorage(), { registry, models }, bg), root = await harness.root(bg, { agent: { model: { provider: driver.provider.id, modelId: driver.getModel().id } } });
    try {
      driver.setResponses([fauxAssistantMessage(fauxToolCall("web_search", { query: "native", urls: ["https://example.test/analyze"] }), { stopReason: "toolUse" }), fauxAssistantMessage("DONE")]);
      await (await root.submit({ type: "input", content: "Use web_search" }, bg)).wait(bg); await root.waitForIdle(bg);
      const result = JSON.stringify((await root.entries({}, 100, undefined, bg)).items);
      expect(result).toContain("NATIVE_WEB_MARKER"); expect(result).toContain("https://example.test/source"); expect(result).toContain('"nativeSearchUsed":true'); expect(result).not.toContain("scratch-fixture-not-an-account");
      expect(result).not.toContain("Native web provider operation unavailable or revoked");
      expect(requests).toHaveLength(1);
      if (id === "deepseek") { expect(requests[0]?.url).toBe("https://api.deepseek.com/anthropic/v1/messages"); expect(JSON.stringify(bodies[0])).toContain("web_search_20260209"); }
      if (id === "google") expect(JSON.stringify(bodies[0])).toMatch(/googleSearch|google_search/);
      if (id === "openai" || id === "xai") expect(JSON.stringify(bodies[0])).toContain('"type":"web_search"');
      revoked = true;
    } finally { await harness.close(bg); }
  });
  it("retains byte-safe Google citations, retrieved/failed status and unverified URL warnings", async () => {
    const observation = new NativeWebObservation("google", false);
    observation.observe({ candidates: [{ content: { parts: [{ text: "é答案" }] }, groundingMetadata: { groundingChunks: [{ web: { title: "Source", uri: "https://example.test" } }], groundingSupports: [{ segment: { endIndex: 8 }, groundingChunkIndices: [0] }] }, url_context_metadata: { url_metadata: [{ retrieved_url: "https://example.test", url_retrieval_status: "URL_RETRIEVAL_STATUS_SUCCESS" }, { url: "https://failed.test", url_retrieval_status: "URL_RETRIEVAL_STATUS_ERROR" }] } }] });
    const formatted = formatUrlContextResult(await observation.result(undefined, () => {}), { modelId: "fixture" });
    expect(JSON.stringify(formatted)).toContain("é答案[1]"); expect(JSON.stringify(formatted)).toContain("Failed: 1");
    expect(JSON.stringify(formatUrlContextResult({ text: "Ungrounded", providerKind: "google" }, { modelId: "fixture" }))).toContain("No verified URL context metadata");
  });
  it("preserves native xAI dialect and Ollama partial URL failures", async () => {
    const model = builtinProviders().find(p => p.id === "xai")?.getModels()[0]; if (!model) throw new Error("xAI model missing");
    expect(getProviderKind(model)).toBe("xai"); expect(getSearchDialect(model)).toBe("grok");
    const observation = new NativeWebObservation("ollama", false);
    observation.observe({ type: "ollama.web.result", mode: "url_context", query: "Read", pages: [{ url: "https://ok.test", title: "OK", content: "content", ok: true }, { url: "https://no.test", ok: false, status: "Ollama fetch failed" }] });
    const result = await observation.result(undefined, () => {}); expect(result.nativeSearchUsed).toBe(false); expect(result.searchResults).toHaveLength(1); expect(JSON.stringify(formatUrlContextResult(result, { modelId: "fixture" }))).toContain("Failed: 1");
  });
});
