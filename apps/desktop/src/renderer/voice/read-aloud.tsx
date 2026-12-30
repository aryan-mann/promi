import { createContext, useContext, useEffect, useMemo, useSyncExternalStore, type ReactNode } from "react";

/**
 * Reading a reply aloud from its actions menu. The voice lives with the chat's composer
 * (`useVoiceMode`), while the menu is on the reply in the transcript, so the composer offers it
 * here and the menu reads it back.
 */
export interface ReadAloud {
  /** Something is being read aloud now. */
  readonly speaking: boolean;
  /** Voice mode already has its own visible stop button. */
  readonly voiceMode: boolean;
  /** Read this reply (Markdown) aloud from the start, instead of anything being read now. Call from a click. */
  speak(markdown: string): void;
  /** Stop reading aloud. */
  stop(): void;
}

class ReadAloudStore {
  private current: ReadAloud | undefined;
  private readonly listeners = new Set<() => void>();

  readonly get = (): ReadAloud | undefined => this.current;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  set(value: ReadAloud | undefined): void {
    if (this.current === value) return;
    this.current = value;
    for (const listener of this.listeners) listener();
  }
}

const ReadAloudContext = createContext<ReadAloudStore | undefined>(undefined);

export function ReadAloudProvider({ children }: { children: ReactNode }) {
  const store = useMemo(() => new ReadAloudStore(), []);
  return <ReadAloudContext.Provider value={store}>{children}</ReadAloudContext.Provider>;
}

/** The composer offers its voice while it has one; undefined takes it away. */
export function useOfferReadAloud(value: ReadAloud | undefined): void {
  const store = useContext(ReadAloudContext);
  useEffect(() => {
    if (!store) return;
    store.set(value);
    return () => { if (store.get() === value) store.set(undefined); };
  }, [store, value]);
}

/** The voice to read a reply with, or undefined when there is none. */
export function useReadAloud(): ReadAloud | undefined {
  const store = useContext(ReadAloudContext);
  return useSyncExternalStore(store?.subscribe ?? noSubscribe, store?.get ?? none, store?.get ?? none);
}

const noSubscribe = () => () => {};
const none = () => undefined;
