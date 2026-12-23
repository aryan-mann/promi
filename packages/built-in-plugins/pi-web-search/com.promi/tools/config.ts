import type { Api, Model } from "@promi/runtime/models";
import type { ProviderKind } from "./types.ts";
export const SUPPORTED_PROVIDERS = ["deepseek", "google-generative-ai", "antigravity", "xai", "openai-responses", "azure-openai-responses", "openai-codex-responses", "anthropic-messages", "ollama"];
/** The model facts these checks read; a full Model or the SDK's tool-filter model both fit. */
export type ModelFacts = Pick<Model<Api>, "provider" | "baseUrl"> & { readonly api: string };
export function getProviderKind(model: ModelFacts): ProviderKind {
  if (model.provider === "deepseek") return "deepseek";
  if (model.provider === "antigravity" || model.api === "antigravity" || model.provider === "google-generative-ai" || model.api === "google-generative-ai") return "google";
  let ollama = model.provider === "ollama-cloud"; try { ollama ||= new URL(model.baseUrl).hostname === "ollama.com"; } catch { /* unsupported metadata remains unsupported */ }
  if (ollama) return "ollama";
  if (model.provider === "xai" && model.api === "openai-responses") return "xai";
  if (["openai-responses", "azure-openai-responses", "openai-codex-responses"].includes(model.api)) return "openai";
  if (model.api === "anthropic-messages") return "anthropic";
  return "unsupported";
}
export function getSearchDialect(model: Model<Api>): "grok" | "openai" {
  // Native compat schemas explicitly permit additional extension properties. Read
  // that supported metadata representation, never cast a surrogate compat model.
  const override = model.compat && Reflect.get(model.compat, "webSearchDialect");
  if (override === "grok" || override === "openai") return override;
  return getProviderKind(model) === "xai" || /^grok([.-]|$)/i.test(model.id) ? "grok" : "openai";
}
/** Gemini and Ollama Cloud read URLs natively; core uses this as url_context's tool model filter. */
export function supportsUrlContext(model: ModelFacts | undefined) { return !!model && ["google", "ollama"].includes(getProviderKind(model)); }
