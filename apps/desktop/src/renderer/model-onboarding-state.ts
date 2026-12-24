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
  startingChat?: boolean;
}): boolean {
  // Greeting activity may arrive before the refreshed model catalogue. Keep the
  // handoff visible, but always yield to explicit navigation or a decision request.
  return state.conversation && !state.browsing && !state.waiting &&
    (state.startingChat || (!state.ready && !state.working));
}

export type SetupChoice = { provider: string; model: string };
export type SetupDraft = {
  provider?: string;
  method?: "key" | "oauth";
  choice?: SetupChoice;
  adding?: boolean;
  reconnecting?: boolean;
};

export function resolveSetupChoice(providers: readonly ModelProviderState[], choice?: SetupChoice) {
  const provider = providers.find(p => p.id === choice?.provider);
  // The core can explicitly enable a hidden model when the person confirms.
  const model = provider?.models.find(m => m.id === choice?.model && m.available);
  return provider?.enabled && provider.configured && model ? { provider, model } : undefined;
}

export type ProviderFilter = "All" | "Sign in" | "API key";
const popular = ["openai", "anthropic", "google", "openrouter", "deepseek", "xai"];

export function setupProviders(providers: ModelProviderState[], query: string, filter: ProviderFilter) {
  const term = query.trim().toLowerCase();
  const openai = providers.find(p => p.id === "openai");
  const codex = providers.find(p => p.id === "openai-codex");
  const matches = (p: ModelProviderState) => {
    if (filter === "Sign in" && !p.supportsOAuth || filter === "API key" && !p.supportsApiKey) return false;
    return !term || [p.name, p.id, ...(p.id === "openai" ? ["ChatGPT"] : [])].some(s => s.toLowerCase().includes(term))
      || p.models.some(m => m.name.toLowerCase().includes(term) || m.id.toLowerCase().includes(term));
  };
  // Use one brand entry, but never hide the only usable route or a Codex-specific search.
  const useCodex = codex && matches(codex) && (!openai || !matches(openai) || term.includes("codex") ||
    (codex.configured && !openai.configured));
  const all = providers.filter(p => p !== (useCodex ? openai : codex) && matches(p))
    .sort((a,b) => a.name.localeCompare(b.name));
  const featured = [...all].sort((a,b) => rank(a)-rank(b)).slice(0,6);
  return { all, featured };
}

function rank(provider: ModelProviderState) {
  const index = popular.indexOf(provider.id === "openai-codex" ? "openai" : provider.id);
  return (provider.configured ? 0 : popular.length+1) + (index < 0 ? popular.length : index);
}

export function modelFamily(model: ModelProviderState["models"][number]) {
  const match = /\b(astra|daybreak|chat|claude|gemini|gpt|grok|llama|deepseek|qwen|mistral)\b/i;
  const name = model.name+" "+model.id;
  if (/\bastra\b/i.test(name)) return "Astra";
  if (/\bdaybreak\b/i.test(name)) return "Daybreak";
  const family = name.match(match)?.[0];
  return family ? family.toLowerCase() === "gpt" ? "GPT" : family[0]!.toUpperCase()+family.slice(1).toLowerCase() : "Other";
}

/** Disable as well as signing out so an environment key cannot silently take over. */
export function disconnectUpdate(provider: ModelProviderState) {
  const stored = provider.usesOAuth || provider.credentialSource === "OAuth" || provider.credentialSource === "stored";
  return stored && !provider.privateCredential?.reference
    ? { enabled: false, removeCredential: true } as const
    : { enabled: false } as const;
}
