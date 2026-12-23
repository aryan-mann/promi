// Intended destination: packages/runtime/src/native-model-api-factories.ts
// Re-export these from @promi/runtime/models. Actual native lazy factories, no compat/global registry.
import type { ProviderStreams } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { mistralConversationsApi } from "@earendil-works/pi-ai/api/mistral-conversations.lazy";
import { nativeWebApi } from "@earendil-works/pi-ai/api/native-web";
export { radiusProvider as nativeConfiguredRadiusProvider } from "@earendil-works/pi-ai/providers/radius";

/** Deliberately finite config adapter slice. Other API strings fail closed, not silently remapped. */
export function nativeConfiguredChatApi(api: string): ProviderStreams {
  switch (api) {
    case "openai-completions": return openAICompletionsApi();
    case "openai-responses": return openAIResponsesApi();
    case "anthropic-messages": return anthropicMessagesApi();
    case "mistral-conversations": return mistralConversationsApi();
    // SDK-owned WEB-ONLY operation, not a general chat adapter or provenance claim.
    case "antigravity": return nativeWebApi();
    default: throw new Error("This configured API needs an explicit native adapter");
  }
}
