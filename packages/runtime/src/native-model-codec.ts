// Intended destination: packages/runtime/src/native-model-codec.ts.
// Export from the independently compiled @promi/runtime/models boundary (see handoff).
import { arr, bool, compile, lit, map, obj, oneOf, opt, str, union, unknown as anyValue } from "@earendil-works/pi-schema";
import { ModelCostSchema, ModelInputLimitsSchema, ModelInputModalitySchema, ModelPromptCacheSchema, ThinkingLevelMapSchema } from "@earendil-works/pi-ai/providers/model-schema";
import { AnthropicMessagesCompatSchema, BedrockCompatSchema, MistralConversationsCompatSchema, OpenAICompletionsCompatSchema, OpenAIResponsesCompatSchema, SystemOneCompatSchema } from "@earendil-works/pi-ai/providers/compat-schema";
import { num } from "@earendil-works/pi-schema";
import type { AnyModel } from "@earendil-works/pi-ai";

const base = {
  id: str({ minLength: 1 }), name: str({ minLength: 1 }), api: str({ minLength: 1 }),
  provider: str({ minLength: 1 }), baseUrl: str({ minLength: 1 }),
  input: arr(ModelInputModalitySchema), inputLimits: opt(ModelInputLimitsSchema),
  cost: ModelCostSchema, headers: opt(map(str())),
};
const sampling = map(anyValue());
const samplingLevels = obj({ off: opt(sampling), minimal: opt(sampling), low: opt(sampling), medium: opt(sampling), high: opt(sampling), xhigh: opt(sampling), max: opt(sampling) }, { open: true });
const chat = {
  ...base, type: opt(lit("chat")), reasoning: bool(), thinkingLevelMap: opt(ThinkingLevelMapSchema),
  promptCache: opt(ModelPromptCacheSchema), contextWindow: num({ exclusiveMinimum: 0 }), maxTokens: num({ exclusiveMinimum: 0 }),
  samplingParams: opt(sampling), samplingParamsByThinkingLevel: opt(samplingLevels),
};
// Validate each API's ACTUAL conditional compat, not a permissive merged surrogate.
const branches = [
  obj({ ...chat, api: lit("openai-completions"), compat: opt(OpenAICompletionsCompatSchema) }, { open: true }),
  obj({ ...chat, api: oneOf(["openai-responses", "azure-openai-responses", "openai-codex-responses"]), compat: opt(OpenAIResponsesCompatSchema) }, { open: true }),
  obj({ ...chat, api: lit("anthropic-messages"), compat: opt(AnthropicMessagesCompatSchema) }, { open: true }),
  obj({ ...chat, api: lit("bedrock-converse-stream"), compat: opt(BedrockCompatSchema) }, { open: true }),
  obj({ ...chat, api: lit("mistral-conversations"), compat: opt(MistralConversationsCompatSchema) }, { open: true }),
];
const genericChat = compile(obj(chat, { open: true }));
const knownChat = compile(union(branches));
const images = compile(obj({ ...base, type: lit("image"), output: arr(ModelInputModalitySchema) }, { open: true }));
const classifier = compile(obj({ ...base, type: lit("classifier"), contextWindow: num({ exclusiveMinimum: 0 }) }, { open: true }));
const systemClassifier = compile(obj({ ...base, type: lit("classifier"), contextWindow: num({ exclusiveMinimum: 0 }), api: oneOf(["typesafe-system-one", "cloudflare-workers-ai-system-one"]), compat: opt(SystemOneCompatSchema) }, { open: true }));
const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const knownApis = new Set(["openai-completions", "openai-responses", "azure-openai-responses", "openai-codex-responses", "anthropic-messages", "bedrock-converse-stream", "mistral-conversations"]);

/** Current native model codec. No defaults/coercion/stripping; unknown JSON extension fields survive. */
export function parseNativeStoredModel(value: unknown): AnyModel {
  if (!isObject(value)) throw new Error("Invalid native model metadata");
  if (value.type === "image") {
    if ("compat" in value) throw new Error("Unsupported native image compatibility metadata");
    if (!images.check(value) || !value.output.includes("image")) throw new Error("Invalid native image metadata");
    return value;
  }
  if (value.type === "classifier") {
    if (value.api === "typesafe-system-one" || value.api === "cloudflare-workers-ai-system-one") {
      if (!systemClassifier.check(value)) throw new Error("Invalid native classifier metadata");
      return value;
    }
    if ("compat" in value || !classifier.check(value)) throw new Error("Unsupported native classifier metadata");
    return value;
  }
  if (typeof value.api === "string" && knownApis.has(value.api)) {
    if (!knownChat.check(value)) throw new Error("Invalid native chat metadata");
    return value;
  }
  if ("compat" in value || !genericChat.check(value)) throw new Error("Unsupported native chat metadata");
  return value;
}
