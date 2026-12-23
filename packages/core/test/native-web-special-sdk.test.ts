// UNRUN. Actual public configured Provider/Models -> maintained SDK web operation.
// Synthetic metadata/credentials and provider HTTP only; NOT native-private provenance.
import { afterEach, expect, it, vi } from "vitest";
import { createModels, createProvider, envApiKeyAuth, nativeConfiguredChatApi, type Model, type Api } from "@promi/runtime/models";
afterEach(() => vi.unstubAllGlobals());
function configured(provider: string, api: string, baseUrl: string, id = "fixture-model"): Model<Api> {
  return { id, name: id, provider, api, baseUrl, reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 4096 };
}
it("uses Ollama's real standalone endpoints, optional fetches, max_results=10 and auth-resolved base", async () => {
  const model = configured("ollama-cloud", "openai-completions", "https://ollama.com/v1"), requests: Array<{ url: string; body: unknown }> = [], observed: unknown[] = [];
  vi.stubGlobal("fetch", async (input: string | Request | URL, init?: RequestInit) => { const request = new Request(input, init), body = JSON.parse(await request.text()); requests.push({ url: request.url, body });
    expect(request.headers.get("authorization")).toBe("Bearer scratch-ollama-key");
    return Response.json(request.url.endsWith("web_search") ? { results: [{ title: "Real response", url: "https://example.test", content: "content" }] } : { title: "Fetched", content: "page" });
  });
  const models = createModels({ authContext: { env: async name => name === "OLLAMA_API_KEY" ? "scratch-ollama-key" : undefined, fileExists: async () => false } });
  models.setProvider(createProvider({ id: model.provider, name: "Configured Ollama Cloud", baseUrl: model.baseUrl, models: [model], auth: { apiKey: envApiKeyAuth("Ollama key", ["OLLAMA_API_KEY"]) }, api: nativeConfiguredChatApi(model.api) }));
  const result = await models.complete(model, { messages: [{ role: "user", content: "query", timestamp: 0 }] }, { nativeWeb: { mode: "web_search", query: "query", urls: ["https://example.test"] }, onProviderStreamEvent: event => { observed.push(event); } });
  expect(result.stopReason).toBe("stop"); expect(requests).toEqual([{ url: "https://ollama.com/api/web_search", body: { query: "query", max_results: 10 } }, { url: "https://ollama.com/api/web_fetch", body: { url: "https://example.test" } }]); expect(JSON.stringify(observed)).toContain("ollama.web.result");
});
it("keeps Antigravity remapping/request envelope inside the genuine SDK operation", async () => {
  const model = configured("antigravity", "antigravity", "https://daily-cloudcode-pa.googleapis.com", "gemini-3.7-flash");
  let captured: unknown;
  vi.stubGlobal("fetch", async (input: string | Request | URL, init?: RequestInit) => { const request = new Request(input, init); captured = JSON.parse(await request.text());
    expect(request.url).toBe("https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse"); expect(request.headers.get("authorization")).toBe("Bearer scratch-token");
    return new Response('data: {"response":{"candidates":[{"content":{"parts":[{"text":"ANTIGRAVITY_RESULT"}]},"finishReason":"STOP"}]}}\n\n', { headers: { "content-type": "text/event-stream" } });
  });
  const models = createModels({ authContext: { env: async name => name === "ANTIGRAVITY_API_KEY" ? JSON.stringify({ token: "scratch-token", projectId: "scratch-project" }) : undefined, fileExists: async () => false } });
  models.setProvider(createProvider({ id: model.provider, name: "Explicit Antigravity web configuration", baseUrl: model.baseUrl, models: [model], auth: { apiKey: envApiKeyAuth("Antigravity token", ["ANTIGRAVITY_API_KEY"]) }, api: nativeConfiguredChatApi(model.api) }));
  const result = await models.complete(model, { messages: [] }, { nativeWeb: { mode: "web_search", query: "query" } });
  expect(result.stopReason).toBe("stop"); expect(JSON.stringify(result.content)).toContain("ANTIGRAVITY_RESULT");
  expect(captured).toEqual({ project: "scratch-project", model: "gemini-3.7-flash-medium", request: { contents: [{ role: "user", parts: [{ text: "query" }] }], tools: [{ google_search: {} }] }, requestType: "AGENT", userAgent: "antigravity" });
});
it("does not publish an aborted standalone result or fall back to chat", async () => {
  const model = configured("ollama-cloud", "openai-completions", "https://ollama.com/v1"), controller = new AbortController(); let count = 0;
  vi.stubGlobal("fetch", async (_input: unknown, init?: RequestInit) => { count++; return new Promise<Response>((_resolve, reject) => { init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true }); controller.abort(); }); });
  const models = createModels({ authContext: { env: async () => "scratch", fileExists: async () => false } });
  models.setProvider(createProvider({ id: model.provider, name: "Configured Ollama", baseUrl: model.baseUrl, models: [model], auth: { apiKey: envApiKeyAuth("Key", ["OLLAMA_API_KEY"]) }, api: nativeConfiguredChatApi(model.api) }));
  const result = await models.complete(model, { messages: [] }, { signal: controller.signal, nativeWeb: { mode: "web_search", query: "query" } });
  expect(count).toBe(1); expect(result.stopReason).toBe("aborted");
});
