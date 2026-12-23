import type { ModelProviderState } from "@promi/protocol";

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
): ModelProviderState[] {
  const search = query.trim().toLowerCase();
  const matches = (value: string) => value.toLowerCase().includes(search);
  return providers.filter((provider) => (!enabledOnly || provider.enabled) &&
    (!search || matches(provider.name) || matches(provider.id) ||
      provider.models.some((model) => matches(model.name) || matches(model.id))));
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
