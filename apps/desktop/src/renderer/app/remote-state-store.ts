import type { ChatSession, ChatSessionState } from "@promi/client";

export interface RemoteStateStore {
  getSnapshot(): ChatSessionState | undefined;
  set(next: ChatSessionState | undefined): void;
  subscribe(listener: () => void): () => void;
}

export interface CachedRemoteSession {
  remote: ChatSession;
  state: ChatSessionState;
  unsubscribe: () => void;
}

/**
 * Isolates live streaming snapshots from root `App()` so token deltas re-render only the
 * conversation subtree rather than the sidebar, shell chrome, and settings routes.
 */
export function createRemoteStateStore(): RemoteStateStore {
  let current: ChatSessionState | undefined;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => current,
    set: (next) => {
      if (Object.is(current, next)) return;
      current = next;
      listeners.forEach((listener) => listener());
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
