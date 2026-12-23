import type { JsonValue, Readable, StateEvent } from "@earendil-works/chord";
import { diffRevisions } from "@earendil-works/chord/delta";

/** Public, immutable snapshot source; unlike Chord Readable this need not expose events(). */
export interface SnapshotSource<T> {
  readonly value: T;
  subscribe(listener: (value: T) => void): () => void;
}

/** One delta mirror per shared runtime, not per attachment. No mutation authority escapes. */
export class ChordStateMirror<T extends JsonValue> implements Readable<T> {
  private current: T;
  private sequence = 0;
  private readonly listeners = new Map<(event: StateEvent<T>) => void, number>();
  private readonly pending: { sequence: number; event: StateEvent<T> }[] = [];
  private delivering = false;
  private stopped = false;
  private unsubscribe: (() => void) | undefined;

  constructor(source: SnapshotSource<T>, private readonly onError: (error: unknown) => void) {
    this.current = source.value;
    // subscribe hydrates synchronously: closes the capture/subscribe gap without another reducer.
    this.unsubscribe = source.subscribe((value) => {
      if (this.stopped || value === this.current) return;
      try {
        const ops = diffRevisions(this.current, value);
        this.current = value;
        this.pending.push({ sequence: ++this.sequence, event: { type: "ops", ops, value } });
        this.flush();
      } catch (error) { this.onError(error); }
    });
  }
  get value(): T { return this.current; }
  subscribe(listener: (value: T) => void): () => void {
    return this.events((event) => listener(event.value));
  }
  events(listener: (event: StateEvent<T>) => void): () => void {
    if (!this.stopped) this.listeners.set(listener, this.sequence);
    try { listener({ type: "snap", value: this.current }); }
    catch (error) { this.listeners.delete(listener); throw error; }
    return () => { this.listeners.delete(listener); };
  }
  close(): void {
    this.stopped = true;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.listeners.clear();
    this.pending.length = 0;
  }
  private flush(): void {
    if (this.delivering) return;
    this.delivering = true;
    try {
      for (let next = this.pending.shift(); next; next = this.pending.shift()) {
        for (const [listener, last] of [...this.listeners]) {
          if (!this.listeners.has(listener) || last >= next.sequence) continue;
          this.listeners.set(listener, next.sequence);
          try { listener(next.event); } catch (error) { this.onError(error); }
        }
      }
    } finally { this.delivering = false; }
  }
}

/** Stops stale views at the last authorized revision, without retaining a live runtime feed. */
export class AttachmentState<T> implements Readable<T> {
  private current: T;
  private readonly listeners = new Set<(event: StateEvent<T>) => void>();
  private unsubscribe: (() => void) | undefined;
  private stopped = false;
  constructor(source: Readable<T>) {
    this.current = source.value;
    this.unsubscribe = source.events((event) => {
      this.current = event.value;
      for (const listener of [...this.listeners]) listener(event);
    });
  }
  get value(): T { return this.current; }
  subscribe(listener: (value: T) => void): () => void { return this.events((event) => listener(event.value)); }
  events(listener: (event: StateEvent<T>) => void): () => void {
    if (!this.stopped) this.listeners.add(listener);
    try { listener({ type: "snap", value: this.current }); }
    catch (error) { this.listeners.delete(listener); throw error; }
    return () => { this.listeners.delete(listener); };
  }
  close(): void {
    this.stopped = true;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.listeners.clear();
  }
}
