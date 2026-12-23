import type { ModelProviderState } from "@promi/protocol";

/** A saved selection alone is not proof that its connection is still usable. */
export function hasUsableSelectedModel(providers: readonly ModelProviderState[]): boolean {
  return providers.some((provider) => provider.enabled && provider.configured &&
    provider.models.some((model) => model.id === provider.selectedModelId && model.enabled && model.available));
}

/** Setup is a view, never a durable completion flag or a replacement for live work. */
export function shouldShowModelOnboarding(state: {
  conversation: boolean;
  ready: boolean;
  browsing: boolean;
  working: boolean;
  waiting: boolean;
}): boolean {
  return state.conversation && !state.ready && !state.browsing && !state.working && !state.waiting;
}
