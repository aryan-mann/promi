const savers = new Set<() => void>();

/** Owners register synchronous flushes; any failure prevents the explicit refresh. */
export function registerRefreshDraftSaver(save: () => void): () => void {
  savers.add(save);
  return () => { savers.delete(save); };
}

export function saveDraftsBeforeRefresh(): void {
  for (const save of savers) save();
}
