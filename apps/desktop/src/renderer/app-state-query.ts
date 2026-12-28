import { fetchCoreStateSection, isRefreshRequired, RefreshRequiredError, onRefreshRequired, subscribeCoreState, updateConfig } from "@promi/client";
import { coreStateSectionSchema } from "@promi/protocol";
import type {
  CoreActivityState,
  CoreBootstrapState,
  CoreChatState,
  CoreConnection,
  CoreModelState,
  CoreStateEnvelope,
  CoreStateInvalidation,
  CoreStateRevisions,
  CoreStateSection,
} from "@promi/protocol";
import {
  keepPreviousData,
  type QueryClient,
  queryOptions,
  skipToken,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useState, useSyncExternalStore } from "react";

import { api } from "./api.js";
import { deferredWaitsKey } from "./deferred-waits-query.js";
import { subscriptionsKey } from "./subscriptions-query.js";
import { markChatBootstrapPhase, markDisconnect } from "./chat-open-profiler.js";

export const coreConnectionKey = ["core", "connection"] as const;

/** Search results depend on chat titles, archive state and latest visible-message time. */
export function chatSearchKey(connection: CoreConnection) {
  return ["chat-search", connection.serverId, connection.httpOrigin] as const;
}

export function coreStateKey(connection: CoreConnection, section: CoreStateSection) {
  return ["core", connection.serverId, connection.httpOrigin, "state", section] as const;
}

function coreConnectionOptions() {
  return queryOptions({
    queryKey: coreConnectionKey,
    retry: (count, error) => !(error instanceof RefreshRequiredError) && count < 3,
    queryFn: async () => {
      const startedAt = performance.now();
      try {
        return await api().coreConnection();
      } finally {
        markChatBootstrapPhase("connection", performance.now() - startedAt);
      }
    },
  });
}

async function fetchSection(
  connection: CoreConnection,
  section: CoreStateSection,
): Promise<CoreStateEnvelope> {
  const startedAt = performance.now();
  return fetchCoreStateSection(connection, section, (profile) => {
    markChatBootstrapPhase("secondary-state", performance.now() - startedAt, {
      section,
      ...(profile.bytes === undefined ? {} : { bytes: profile.bytes }),
      ...(profile.traceId === undefined ? {} : { traceId: profile.traceId }),
      ...(profile.bodyReadMs === undefined ? {} : { bodyReadMs: profile.bodyReadMs }),
      ...(profile.validationMs === undefined ? {} : { validationMs: profile.validationMs }),
    });
  });
}

export function bootstrapStateOptions(connection: CoreConnection | undefined) {
  return queryOptions({
    queryKey: connection
      ? coreStateKey(connection, "bootstrap")
      : ["core", "pending", "state", "bootstrap"] as const,
    queryFn: connection
      ? async () => {
          const startedAt = performance.now();
          let bytes: number | undefined;
          const envelope = await fetchCoreStateSection(connection, "bootstrap", (profile) => {
            bytes = profile.bytes;
          });
          if (envelope.section !== "bootstrap") throw new Error("Invalid bootstrap state response");
          markChatBootstrapPhase("app-state", performance.now() - startedAt, {
            ...(bytes === undefined ? {} : { bytes }),
          });
          return envelope;
        }
      : skipToken,
    placeholderData: keepPreviousData,
    staleTime: Infinity,
  });
}

export function chatStateOptions(connection: CoreConnection | undefined) {
  return queryOptions({
    queryKey: connection
      ? coreStateKey(connection, "chats")
      : ["core", "pending", "state", "chats"] as const,
    queryFn: connection
      ? async () => {
          const envelope = await fetchSection(connection, "chats");
          if (envelope.section !== "chats") throw new Error("Invalid chat state response");
          return envelope;
        }
      : skipToken,
    placeholderData: keepPreviousData,
    staleTime: Infinity,
  });
}

export function settingsStateOptions(connection: CoreConnection | undefined) {
  return queryOptions({
    queryKey: connection
      ? coreStateKey(connection, "settings")
      : ["core", "pending", "state", "settings"] as const,
    queryFn: connection
      ? async () => {
          const envelope = await fetchSection(connection, "settings");
          if (envelope.section !== "settings") throw new Error("Invalid settings state response");
          return envelope;
        }
      : skipToken,
    placeholderData: keepPreviousData,
    staleTime: Infinity,
  });
}

export function modelStateOptions(connection: CoreConnection | undefined) {
  return queryOptions({
    queryKey: connection
      ? coreStateKey(connection, "models")
      : ["core", "pending", "state", "models"] as const,
    queryFn: connection
      ? async () => {
          const envelope = await fetchSection(connection, "models");
          if (envelope.section !== "models") throw new Error("Invalid model state response");
          return envelope;
        }
      : skipToken,
    placeholderData: keepPreviousData,
    staleTime: Infinity,
  });
}

export function activityStateOptions(connection: CoreConnection | undefined) {
  return queryOptions({
    queryKey: connection
      ? coreStateKey(connection, "activity")
      : ["core", "pending", "state", "activity"] as const,
    queryFn: connection
      ? async () => {
          const envelope = await fetchSection(connection, "activity");
          if (envelope.section !== "activity") throw new Error("Invalid activity state response");
          return envelope;
        }
      : skipToken,
    placeholderData: keepPreviousData,
    staleTime: Infinity,
  });
}

export function automationStateOptions(connection: CoreConnection | undefined) {
  return queryOptions({
    queryKey: connection
      ? coreStateKey(connection, "automations")
      : ["core", "pending", "state", "automations"] as const,
    queryFn: connection
      ? async () => {
          const envelope = await fetchSection(connection, "automations");
          if (envelope.section !== "automations") {
            throw new Error("Invalid automation state response");
          }
          return envelope;
        }
      : skipToken,
    placeholderData: keepPreviousData,
    staleTime: Infinity,
  });
}

/** Query reuses a pending first read even when invalidated. A write or a push
 * can arrive after that read took its snapshot. Only those reads need a follow-up. */
async function refreshQueries(client: QueryClient, queryKey: readonly unknown[], exact = false) {
  const filter = { queryKey, exact };
  const initial = client.getQueryCache().findAll(filter)
    .filter(query => query.state.fetchStatus === "fetching" && query.state.data === undefined);
  await client.invalidateQueries(filter);
  if (initial.length) await client.invalidateQueries({ ...filter, predicate: query => initial.includes(query) });
}

export async function invalidateCoreState(
  queryClient: QueryClient,
  connection: CoreConnection,
  ...sections: CoreStateSection[]
): Promise<void> {
  await Promise.all([
    ...sections.map((section) =>
      refreshQueries(queryClient, coreStateKey(connection, section), section !== "settings"),
    ),
    ...(sections.includes("chats")
      ? [refreshQueries(queryClient, chatSearchKey(connection))]
      : []),
    ...(sections.includes("activity")
      ? [refreshQueries(queryClient, deferredWaitsKey(connection)), refreshQueries(queryClient, subscriptionsKey(connection))]
      : []),
  ]);
}

/** Read the shared connection query without opening another product-state subscription. */
export function useCoreConnection(): CoreConnection | undefined {
  return useQuery(coreConnectionOptions()).data;
}

const derivedNoticeRevisions = new WeakMap<QueryClient, Map<string, number>>();

function invalidateDerivedRevision(
  client: QueryClient,
  prefix: readonly unknown[],
  revision: number,
): void {
  let observed = derivedNoticeRevisions.get(client);
  if (!observed) { observed = new Map(); derivedNoticeRevisions.set(client, observed); }
  const identity = JSON.stringify(prefix);
  const queries = client.getQueryCache().findAll({ queryKey: prefix });
  if ((observed.get(identity) ?? -1) >= revision && !queries.some((query) => query.state.status === "error")) return;
  observed.set(identity, revision);
  void refreshQueries(client, prefix);
}

function invalidateVaultRevision(client: QueryClient, connection: CoreConnection, revision: number): void {
  invalidateDerivedRevision(client, [...coreStateKey(connection, "settings"), "private-vault"], revision);
}

function invalidateDeferredWaitsRevision(client: QueryClient, connection: CoreConnection, revision: number): void {
  invalidateDerivedRevision(client, deferredWaitsKey(connection), revision);
}

export function applyStateInvalidation(
  queryClient: QueryClient,
  connection: CoreConnection,
  event: CoreStateInvalidation,
): void {
  const key = coreStateKey(connection, event.section);
  if (event.section === "settings") invalidateVaultRevision(queryClient, connection, event.revision);
  // This separate read can lag the section cache even when that cache is already current,
  // but must only invalidate when the activity revision advances (or on first observation/error).
  if (event.section === "activity") {
    invalidateDeferredWaitsRevision(queryClient, connection, event.revision);
    invalidateDerivedRevision(queryClient, subscriptionsKey(connection), event.revision);
  }
  const current = queryClient.getQueryData<CoreStateEnvelope>(key);
  if (current && current.revision >= event.revision) return;
  void refreshQueries(queryClient, key, true);
  if (event.section === "chats") {
    void refreshQueries(queryClient, chatSearchKey(connection));
  }
}

export function reconcileStateRevisions(
  queryClient: QueryClient,
  connection: CoreConnection,
  revisions: CoreStateRevisions,
): void {
  for (const section of coreStateSectionSchema.options) {
    applyStateInvalidation(queryClient, connection, { section, revision: revisions[section] });
  }
}

/**
 * Load independently revisioned HTTP resources and fold Socket.IO updates into their query entries.
 * The large model catalogue is no longer retransmitted when unrelated product state changes.
 */
export function useCoreAppState(): {
  connection: CoreConnection | undefined;
  workspaceDirectory: string | undefined;
  activity: CoreActivityState | undefined;
  /** Undefined until the catalogue arrives; an empty result means no providers. */
  modelProviders: CoreModelState["modelProviders"] | undefined;
  bootstrap: CoreBootstrapState | undefined;
  chatState: CoreChatState | undefined;
  /** Both bootstrap and chats have resolved, so the shell and sidebar can paint immediately. */
  bootstrapChatsReady: boolean;
  error: Error | undefined;
  workspaceStatus: "connecting" | "connected" | "reconnecting";
  /** The core was upgraded to another app contract; this page must reload before changing anything. */
  refreshRequired: boolean;
} {
  const queryClient = useQueryClient();
  const [workspaceStatus, setWorkspaceStatus] = useState<"connecting" | "connected" | "reconnecting">("connecting");
  const refreshRequired = useSyncExternalStore(onRefreshRequired, isRefreshRequired, () => false);
  const [subscriptionError, setSubscriptionError] = useState<Error>();
  const connectionQuery = useQuery(coreConnectionOptions());
  const connection = connectionQuery.data;
  const bootstrapQuery = useQuery(bootstrapStateOptions(connection));
  const chatQuery = useQuery(chatStateOptions(connection));
  const settingsQuery = useQuery(settingsStateOptions(connection));
  const activityQuery = useQuery(activityStateOptions(connection));
  // Fetched alongside the rest, not after it: until it arrives nobody can tell whether a model is set up.
  const modelQuery = useQuery(modelStateOptions(connection));

  const timezoneMissing =
    settingsQuery.isSuccess &&
    !settingsQuery.isPlaceholderData &&
    !settingsQuery.data?.state.config.value.timezone;
  // Synchronize the browser timezone once into durable settings. The server's initialize-only
  // operation prevents reconnects, Strict Mode and a second device from overwriting user choice.
  useEffect(() => {
    if (!connection || !timezoneMissing || refreshRequired) return;
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!timezone) return;
    void updateConfig(connection, { initializeTimezone: timezone }).then(
      () => invalidateCoreState(queryClient, connection, "settings"),
      () => { /* General Settings remains available when browser initialization fails. */ },
    );
  }, [connection, queryClient, timezoneMissing, refreshRequired]);

  useEffect(() => {
    if (!connection || refreshRequired) return;
    setSubscriptionError(undefined);
    setWorkspaceStatus("connecting");
    return subscribeCoreState(connection, {
      onInvalidate: (event) => {
        setWorkspaceStatus("connected");
        applyStateInvalidation(queryClient, connection, event);
      },
      onSync: (revisions) => reconcileStateRevisions(queryClient, connection, revisions),
      onConnect: () => {
        setWorkspaceStatus("connected");
        setSubscriptionError(undefined);
      },
      onDisconnect: () => {
        markDisconnect("workspace");
        setWorkspaceStatus("reconnecting");
      },
      onError: setSubscriptionError,
    });
  }, [connection, queryClient, refreshRequired]);

  // The notification socket carries revisions only. Keep activity (especially pending
  // interactions) current via HTTP during an outage without retiring the chat client.
  useEffect(() => {
    if (!connection || workspaceStatus !== "reconnecting" || refreshRequired) return;
    const refresh = () => {
      for (const section of ["activity", "chats", "settings", "models"] as const) {
        void queryClient.refetchQueries({ queryKey: coreStateKey(connection, section), exact: true, type: "active" }, { cancelRefetch: false });
      }
    };
    refresh();
    const timer = window.setInterval(refresh, 5_000);
    return () => window.clearInterval(timer);
  }, [connection, queryClient, workspaceStatus, refreshRequired]);

  // Automations are read by the rail and editor, not a prerequisite for chat.
  const bootstrap = bootstrapQuery.data?.state;
  const chatState = chatQuery.data?.state;
  const cause =
    connectionQuery.error ??
    bootstrapQuery.error ??
    chatQuery.error ??
    settingsQuery.error ??
    activityQuery.error ??
    subscriptionError;
  return {
    connection,
    // Prior data keeps views visible on reconnect, but must not choose a new chat's directory.
    workspaceDirectory: settingsQuery.isPlaceholderData ? undefined : settingsQuery.data?.state.filesystem.workspaceDirectory,
    activity: activityQuery.data?.state,
    modelProviders: modelQuery.data?.state.modelProviders,
    bootstrap,
    chatState,
    bootstrapChatsReady: Boolean(bootstrap && chatState),
    error: cause instanceof Error ? cause : cause ? new Error(String(cause)) : undefined,
    workspaceStatus,
    refreshRequired,
  };
}
