export class SessionDraftStore<Value> {
  private readonly entries = new Map<string, Value>();
  private readonly listeners = new Map<string, Set<() => void>>();

  constructor(private readonly persistence?: { key: string; parse: (value: unknown) => Value }) {
    if (!persistence || typeof sessionStorage === "undefined") return;
    try {
      const saved: unknown = JSON.parse(sessionStorage.getItem(persistence.key) ?? "[]");
      if (!Array.isArray(saved)) return;
      for (const entry of saved) {
        if (Array.isArray(entry) && typeof entry[0] === "string") {
          this.entries.set(entry[0], persistence.parse(entry[1]));
        }
      }
    } catch { /* Keep malformed or unavailable storage from preventing startup. */ }
  }

  /** Explicit refresh must surface quota/storage failures rather than discard attachments. */
  saveForRefresh(): void {
    if (this.persistence) sessionStorage.setItem(this.persistence.key, JSON.stringify([...this.entries]));
  }

  private saveBestEffort(): void {
    try { this.saveForRefresh(); } catch { /* Explicit refresh checks again. */ }
  }

  get(key: string): Value | undefined {
    return this.entries.get(key);
  }

  subscribe(key: string, listener: () => void): () => void {
    const listeners = this.listeners.get(key) ?? new Set();
    this.listeners.set(key, listeners);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.listeners.delete(key);
    };
  }

  set(key: string, value: Value): void {
    if (this.entries.has(key) && Object.is(this.entries.get(key), value)) return;
    this.entries.set(key, value);
    this.saveBestEffort();
    for (const listener of this.listeners.get(key) ?? []) listener();
  }

  delete(key: string): void {
    if (!this.entries.delete(key)) return;
    this.saveBestEffort();
    for (const listener of this.listeners.get(key) ?? []) listener();
  }
}

/** Bounded storage for disposable navigation state, never for unsaved user work. */
export class SessionMemoryCache<Value> {
  private readonly entries = new Map<string, Value>();

  constructor(private readonly limit: number) {
    if (!Number.isInteger(limit) || limit < 1) throw new Error("Cache limit must be positive");
  }

  get(key: string): Value | undefined {
    const value = this.entries.get(key);
    if (value === undefined) return undefined;
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  set(key: string, value: Value): void {
    this.entries.delete(key);
    this.entries.set(key, value);
    while (this.entries.size > this.limit) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  delete(key: string): void {
    this.entries.delete(key);
  }
}
