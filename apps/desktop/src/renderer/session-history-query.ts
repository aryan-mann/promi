import type { TranscriptItem } from "@promi/protocol";
import { fetchSessionHistory } from "@promi/client";
import type { ConversationMarker } from "@promi/protocol";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef } from "react";

import { useCoreConnection } from "./app-state-query.js";

export function mightHaveSessionHistory(
  liveTranscript: readonly Pick<TranscriptItem, "role">[],
  messageCount: number,
): boolean {
  let userMessages = 0;
  let visibleMessages = 0;
  for (const item of liveTranscript) {
    if (item.role === "user") userMessages += 1;
    if (item.role === "user" || item.role === "assistant") visibleMessages += 1;
  }
  return (
    userMessages >= 20 ||
    liveTranscript.length >= 8 ||
    messageCount > visibleMessages
  );
}

export function uniqueHistoryItems(
  history: readonly TranscriptItem[],
  live: readonly Pick<TranscriptItem, "id">[],
): TranscriptItem[] {
  const seen = new Set(live.map((item) => item.id));
  return history.filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

export function sessionHistoryKey(
  sessionId: string,
  httpOrigin: string,
) {
  return ["session-history", httpOrigin, sessionId] as const;
}

export function historyEpoch(
  markers: readonly ConversationMarker[],
  liveBoundary?: string,
): string {
  return `${markers.at(-1)?.id ?? "none"}:${liveBoundary ?? "none"}`;
}

const EMPTY_HISTORY_ITEMS: readonly TranscriptItem[] = [];

/**
 * Pages of turns that compaction removed from the live snapshot.
 *
 * The live ChatSession transcript stays authoritative for the current
 * window. These pages only prepend older messages when the user scrolls up.
 */
export function useSessionHistory(
  sessionId: string | undefined,
  markers: readonly ConversationMarker[],
  enabled: boolean,
  liveBoundary?: string,
  mightHaveOlder = false,
  liveTranscript: readonly Pick<TranscriptItem, "id">[] = [],
) {
  const connection = useCoreConnection();
  const epoch = historyEpoch(markers, liveBoundary);
  const query = useInfiniteQuery({
    queryKey:
      connection && sessionId
        ? sessionHistoryKey(sessionId, connection.httpOrigin)
        : ["session-history", "pending"],
    queryFn: ({ pageParam }) => {
      if (!connection || !sessionId) {
        throw new Error("Chat history is not available while disconnected");
      }
      return fetchSessionHistory(connection, sessionId, { before: pageParam });
    },
    enabled: false,
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextBefore ?? undefined,
  });
  const previous = useRef({ sessionId, epoch });

  useEffect(() => {
    const prior = previous.current;
    if (prior.sessionId !== sessionId) {
      previous.current = { sessionId, epoch };
      return;
    }
    if (prior.epoch === epoch) return;
    previous.current = { sessionId, epoch };
    if (!connection || !enabled || !sessionId || !query.data) return;
    // Refetch in place so a new compaction adds its turns without replacing already loaded pages.
    void query.refetch();
  }, [connection, enabled, epoch, query.data, query.refetch, sessionId]);

  const rawPageItems = useMemo<readonly TranscriptItem[]>(() => {
    const pages = query.data?.pages;
    if (!pages || pages.length === 0) return EMPTY_HISTORY_ITEMS;
    const flattened = [...pages].reverse().flatMap((page) => page.items) as TranscriptItem[];
    return flattened.length === 0 ? EMPTY_HISTORY_ITEMS : flattened;
  }, [query.data]);

  // Track only the subset of raw page item IDs that currently overlap `liveTranscript` as a
  // primitive key so streaming deltas on the active turn never allocate a new `items` array.
  const overlappingLiveKey = useMemo(() => {
    if (rawPageItems.length === 0 || liveTranscript.length === 0) return "";
    const liveIds = new Set(liveTranscript.map((item) => item.id));
    let key = "";
    for (const item of rawPageItems) {
      if (liveIds.has(item.id)) key += `${item.id}\0`;
    }
    return key;
  }, [liveTranscript, rawPageItems]);

  // A page may overlap the live window (or another page). Rendering the same message id twice
  // gives React duplicate keys, which leaves stale copies behind on every update, so the live
  // transcript wins and each id appears once.
  const items = useMemo<readonly TranscriptItem[]>(() => {
    if (rawPageItems.length === 0) return EMPTY_HISTORY_ITEMS;
    const hidden = overlappingLiveKey
      ? new Set(overlappingLiveKey.split("\0").filter(Boolean))
      : undefined;
    const seen = new Set<string>();
    const next: TranscriptItem[] = [];
    for (const item of rawPageItems) {
      if (hidden?.has(item.id) || seen.has(item.id)) continue;
      seen.add(item.id);
      next.push(item);
    }
    return next.length === 0 ? EMPTY_HISTORY_ITEMS : next;
  }, [overlappingLiveKey, rawPageItems]);

  const loadOlder = useCallback(() => {
    if (!connection || !sessionId || !enabled || query.isFetching) return;
    if (!query.data) {
      void query.refetch();
      return;
    }
    if (query.hasNextPage) void query.fetchNextPage({ cancelRefetch: false });
  }, [
    connection,
    enabled,
    query.data,
    query.fetchNextPage,
    query.hasNextPage,
    query.isFetching,
    query.refetch,
    sessionId,
  ]);

  return {
    items,
    hasOlder: query.data
      ? Boolean(query.hasNextPage)
      : markers.length > 0 || mightHaveOlder,
    loadingOlder: query.isFetching,
    olderLoadFailed: query.isFetchNextPageError || (!query.data && query.isError),
    pageCount: query.data?.pages.length ?? 0,
    loadOlder: connection && sessionId && enabled ? loadOlder : undefined,
  };
}
