// UNRUN. Replaces the obsolete Google-only candidate's selection/url test API.
// Real provider/Harness workflows live in native-web-provider-flows.test.ts.
import { describe, expect, it } from "vitest";
import { builtinProviders } from "@promi/runtime/models";
import { supportsUrlContext } from "../../built-in-plugins/pi-web-search/com.promi/tools/search.ts";
import { modelAvailableTools } from "../src/core/system/plugins/tool-model-filters.js";
const filters = new Map([["url_context", supportsUrlContext]]);
const nativeWebModelTools = <T extends { name: string }>(tools: readonly T[], model: Parameters<typeof modelAvailableTools>[1]) => modelAvailableTools(tools, model, filters);
describe("native per-chat web tool selection", () => {
  it("filters only tools with a plugin model filter (URL Context), never adds a disabled/missing tool or widens other tools", () => {
    const providers = builtinProviders(), google = providers.find(p => p.id === "google")?.getModels().find(m => m.api === "google-generative-ai"), openai = providers.find(p => p.id === "openai")?.getModels().find(m => m.api === "openai-responses");
    expect(google).toBeDefined(); expect(openai).toBeDefined();
    const tools = [{ name: "read" }, { name: "web_search" }, { name: "url_context" }];
    expect(nativeWebModelTools(tools, google)).toEqual(tools); expect(nativeWebModelTools(tools, openai)).toEqual(tools.slice(0, 2)); expect(nativeWebModelTools([], google)).toEqual([]);
    expect(supportsUrlContext(undefined)).toBe(false);
    expect(modelAvailableTools(tools, google, new Map([["url_context", () => { throw new Error("broken filter"); }]]))).toEqual(tools.slice(0, 2));
  });
});
