import type { ModelProviderState, ModelProviderUpdate } from "@promi/protocol";

/** Keep the core's preferred order within each user-relevant availability group. */
export function orderModelProviders(
  providers: readonly ModelProviderState[],
): ModelProviderState[] {
  return [...providers].sort((left, right) => providerRank(left) - providerRank(right));
}

/** Visibility is a local list filter, never a change to provider or model enablement. */
export function filterModelProviders(
  providers: readonly ModelProviderState[],
  query: string,
  enabledOnly = true,
  editOrder: readonly string[] = [],
): ModelProviderState[] {
  const search = query.trim().toLowerCase();
  const matches = (value: string) => value.toLowerCase().includes(search);
  const positions = new Map(editOrder.map((id, index) => [id, index]));
  const visible = providers.filter((provider) => (!enabledOnly || provider.enabled || positions.has(provider.id)) &&
    (!search || matches(provider.name) || matches(provider.id) ||
      provider.models.some((model) => matches(model.name) || matches(model.id))));
  return positions.size ? visible.sort((a, b) =>
    (positions.get(a.id) ?? positions.size) - (positions.get(b.id) ?? positions.size)) : visible;
}

export function previewProvider(savedProvider: ModelProviderState, pending?: ModelProviderUpdate): ModelProviderState {
  return pending ? {
    ...savedProvider,
    enabled: pending.enabled ?? savedProvider.enabled,
    models: savedProvider.models.map(model => ({
      ...model, enabled: pending.models?.[model.id] ?? model.enabled,
    })),
  } : savedProvider;
}

/** Bulk actions cover the provider, not just the visible page. */
export function modelVisibilityChanges(provider: ModelProviderState, enabled: boolean) {
  return Object.fromEntries(provider.models.filter(model => model.enabled !== enabled)
    .map(model => [model.id, enabled]));
}

export function editableModels(provider: ModelProviderState, kept: readonly string[]) {
  return provider.models.filter(model => model.enabled || kept.includes(model.id));
}

export const SETUP_MODEL_PAGE_SIZE = 8;

export interface ModelPage<T> {
  items: T[];
  page: number;
  pageCount: number;
  start: number;
  end: number;
}

/** Clamp a requested page so a shrinking list never shows an empty page. */
export function pageModels<T>(
  models: readonly T[],
  requestedPage: number,
  pageSize = SETUP_MODEL_PAGE_SIZE,
): ModelPage<T> {
  const pageCount = Math.max(1, Math.ceil(models.length / pageSize));
  const page = Math.min(Math.max(0, requestedPage), pageCount - 1);
  const start = page * pageSize;
  const items = models.slice(start, start + pageSize);
  return { items, page, pageCount, start, end: start + items.length };
}

/** Setup offers every available model; choosing one can explicitly enable it. */
export function setupModelOptions(provider: ModelProviderState, query: string): ModelProviderState["models"] {
  const matches = (value: string): boolean => value.toLowerCase().includes(query);
  const providerMatches = matches(provider.name) || matches(provider.id);
  return provider.models.filter((model) => model.available &&
    (!query || providerMatches || matches(model.name) || matches(model.id)));
}

function providerRank(provider: ModelProviderState): number {
  if (provider.enabled) return 0;
  if (provider.configured) return 1;
  return 2;
}
