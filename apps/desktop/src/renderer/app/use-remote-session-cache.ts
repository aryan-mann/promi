import { useQueryClient } from "@tanstack/react-query";
import { sessionTrajectoryOptions, previewFromAttachment } from "../session-trajectory-query.js";
import { useCoreConnection } from "../app-state-query.js";
import type { ChatSession } from "@promi/client";
import { useCallback, useRef, type RefObject } from "react";

import { markMessageSendRenderDispatch, markMessageSendStateReceived } from "../message-send-profiler.js";
import { subscribeToRemoteState } from "../remote-state-subscription.js";
import type { CachedRemoteSession, RemoteStateStore } from "./remote-state-store.js";

/** One live attachment. Retired views can supply only a bounded read-only preview. */
export function useRemoteSessionCache(
  remoteStateStore: RemoteStateStore,
  activeSessionIdRef: RefObject<string | undefined>,
) {
  const connection = useCoreConnection();
  const queryClient = useQueryClient();
  const remoteCacheRef = useRef(new Map<string, CachedRemoteSession>());
  const remoteReleases = useRef(new Map<string, Promise<void>>());

  const releaseRemote = useCallback((remote: ChatSession, remember = false): Promise<void> => {
    const id = remote.id;
    const preview = remember && connection && previewFromAttachment(connection, remote.attachment, remote.state.snapshot);
    if (connection && preview) {
      const key = sessionTrajectoryOptions(connection, id).queryKey;
      // A superseded response must not replace the last live transcript.
      void queryClient.cancelQueries({ queryKey: key, exact: true });
      queryClient.setQueryData(key, preview);
    }
    const release = remote.dispose().catch(() => {});
    if (id) {
      remoteReleases.current.set(id, release);
      void release.finally(() => {
        if (remoteReleases.current.get(id) === release) remoteReleases.current.delete(id);
      });
    }
    return release;
  }, [connection, queryClient]);

  const cacheRemote = useCallback((remote: ChatSession): CachedRemoteSession => {
    const id = remote.id;
    if (!id) throw new Error("The opened conversation has no ID");
    const cached = remoteCacheRef.current.get(id);
    if (cached?.remote === remote) return cached;
    if (cached) {
      remoteCacheRef.current.delete(id);
      cached.unsubscribe();
      void releaseRemote(cached.remote);
    }
    const entry: CachedRemoteSession = {
      remote,
      state: remote.state,
      unsubscribe: () => {},
    };
    entry.unsubscribe = subscribeToRemoteState(
      remote,
      (state) => {
        entry.state = state;
        markMessageSendRenderDispatch(id);
        if (activeSessionIdRef.current === id) remoteStateStore.set(state);
      },
      (state) => markMessageSendStateReceived(id, state.transcript),
    );
    remoteCacheRef.current.set(id, entry);
    return entry;
  }, [releaseRemote, remoteStateStore]);

  const evictCachedRemote = useCallback(async (sessionId: string): Promise<void> => {
    const entry = remoteCacheRef.current.get(sessionId);
    if (!entry) return;
    remoteCacheRef.current.delete(sessionId);
    entry.unsubscribe();
    await releaseRemote(entry.remote);
  }, [releaseRemote]);

  const trimRemoteCache = useCallback((activeId: string | undefined): void => {
    const evictions = [...remoteCacheRef.current].flatMap(([id, entry]) =>
      id !== activeId || !entry.remote.attached ? [id] : [],
    );
    for (const id of evictions) {
      const entry = remoteCacheRef.current.get(id);
      if (!entry) continue;
      remoteCacheRef.current.delete(id);
      entry.unsubscribe();
      void releaseRemote(entry.remote, true);
    }
  }, [releaseRemote]);

  return { remoteCacheRef, remoteReleases, releaseRemote, cacheRemote, evictCachedRemote, trimRemoteCache };
}
