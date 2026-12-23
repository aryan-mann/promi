import type { ModelMetadata } from "@promi/protocol";
import type { ModelProviderState } from "@promi/protocol";

export type ModelOption = Pick<
  ModelMetadata,
  "provider" | "id" | "name" | "authenticated" | "supportedThinkingLevels"
>;

/** Derive the chat model catalogue from live product settings without reconnecting Pi. */
export function enabledModelOptions(
  providers: readonly ModelProviderState[],
): ModelOption[] {
  return providers.flatMap((provider) =>
    provider.enabled
      ? provider.models
          .filter((model) => model.enabled)
          .map((model) => ({
            provider: provider.id,
            id: model.id,
            name: model.name,
            authenticated: model.available,
            supportedThinkingLevels: model.supportedThinkingLevels ?? ["off"],
          }))
      : [],
  );
}
