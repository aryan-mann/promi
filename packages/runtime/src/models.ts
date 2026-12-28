// The native model cohort stays owned by this compiled runtime package, independently of
// the browser transport's pinned Chord version. These are the actual public native APIs.
export * from "@earendil-works/pi-ai";
export { toolIntent } from "@side-labs/meta-harness";
export { MODEL_THINKING_LEVELS } from "@earendil-works/pi-ai/providers/model-schema";
export { parseNativeStoredModel } from "./native-model-codec";
export { nativeConfiguredChatApi, nativeConfiguredRadiusProvider } from "./native-model-api-factories";
export { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { createModels, isModelType, type CreateModelsOptions, type Model, type Provider } from "@earendil-works/pi-ai";
import { builtinProviders as piBuiltinProviders } from "@earendil-works/pi-ai/providers/all";
import { openaiProvider as piOpenaiProvider } from "@earendil-works/pi-ai/providers/openai";

// Catalog-only backport from pi-ai 1.10.0 (providers/data/{openai,openai-codex}.json).
// Remove when the pinned Pi cohort carries Astra. Keep the existing auth and transports.
function withAstra(provider: Provider): Provider {
  const codex = provider.id === "openai-codex";
  if (!codex && provider.id !== "openai") return provider;
  const astra: Model<"openai-responses" | "openai-codex-responses"> = {
    type: "chat",
    id: "gpt-6.3-astra",
    name: "GPT-6.3 Astra",
    api: codex ? "openai-codex-responses" : "openai-responses",
    provider: provider.id,
    baseUrl: codex ? "https://chatgpt.com/backend-api" : "https://api.openai.com/v1",
    reasoning: true,
    input: ["text", "image"],
    cost: {
      input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10,
      tiers: [{ inputTokensAbove: 272_000, input: 16, output: 60, cacheRead: 0.8, cacheWrite: 20 }],
    },
    contextWindow: 272_000,
    maxTokens: 128_000,
    thinkingLevelMap: { off: null, minimal: codex ? "low" : null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" },
    compat: {
      supportsOpenAIGrammarTools: true, supportsAdditionalTools: true, supportsToolSearch: true,
      supportsMidConvoSystemMessages: true, supportsMidConvoEffort: true,
      ...(codex ? {} : { supportsStrictMode: true, supportsExplicitPromptCacheMode: true }),
    },
    inputLimits: {
      ...(codex ? {} : { maxRequestBytes: 536_870_912 }),
      images: {
        ...(codex ? {} : { maxPerRequest: 1500 }),
        resize: { maxWidth: 2000, maxHeight: 2000, maxBytes: 4_718_592, jpegQuality: 80 },
      },
    },
  };
  const getAllModels = () => {
    const models = provider.getAllModels?.() ?? provider.getModels();
    return models.some(model => isModelType(model, "chat") && model.id === astra.id) ? models : [...models, astra];
  };
  return { ...provider, getAllModels, getModels: () => getAllModels().filter(model => isModelType(model, "chat")) };
}

export function openaiProvider(): Provider { return withAstra(piOpenaiProvider()); }
export function builtinProviders(): Provider[] { return piBuiltinProviders().map(withAstra); }
export function builtinModels(options?: CreateModelsOptions) {
  const models = createModels(options);
  for (const provider of builtinProviders()) models.setProvider(provider);
  return models;
}
export { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
export { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
export { mistralProvider } from "@earendil-works/pi-ai/providers/mistral";
export { typesafeProvider } from "@earendil-works/pi-ai/providers/typesafe";
