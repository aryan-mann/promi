import { listComposerActions, listComposerSendApprovals, listSpeechOutputs } from "@promi/client";
import type { ComposerAction, CoreConnection, SpeechOutput } from "@promi/protocol";
import { keepPreviousData, queryOptions, skipToken, useQuery, type QueryClient } from "@tanstack/react-query";

import { settingsStateOptions, useCoreConnection } from "../app-state-query.js";

function connectionKey(connection: CoreConnection | undefined) {
  return ["core", connection?.serverId ?? "pending", connection?.httpOrigin ?? "pending"] as const;
}

/** Follows the settings revision: turning a plugin or its setting on or off refreshes it. */
export function composerActionsOptions(connection: CoreConnection | undefined, settingsRevision: number | undefined) {
  return queryOptions({
    queryKey: [...connectionKey(connection), "composer-actions", settingsRevision ?? null] as const,
    queryFn: connection && settingsRevision !== undefined
      ? ({ signal }) => listComposerActions(connection, signal)
      : skipToken,
    staleTime: Infinity,
  });
}

export function composerSendApprovalsOptions(connection: CoreConnection | undefined) {
  return queryOptions({
    queryKey: [...connectionKey(connection), "composer-send-approvals"] as const,
    queryFn: connection ? ({ signal }) => listComposerSendApprovals(connection, signal) : skipToken,
  });
}

/** After send access changes, the action list (which carries `sendAllowed`) and the approvals reload. */
export function invalidateComposerSendAccess(client: QueryClient, connection: CoreConnection | undefined): Promise<void> {
  return Promise.all([
    client.invalidateQueries({ queryKey: [...connectionKey(connection), "composer-actions"] }),
    client.invalidateQueries({ queryKey: [...connectionKey(connection), "composer-send-approvals"] }),
  ]).then(() => undefined);
}

const NO_ACTIONS: readonly ComposerAction[] = [];

/**
 * Active plugins' composer actions in plugin order; empty while first loading or when none are on.
 * A settings change keeps the previous list until the new one arrives, so voice mode and the
 * buttons don't flicker off and back on.
 */
export function useComposerActionList(): readonly ComposerAction[] {
  const connection = useCoreConnection();
  const settingsRevision = useQuery({ ...settingsStateOptions(connection), select: (state) => state.revision }).data;
  return useQuery({ ...composerActionsOptions(connection, settingsRevision), placeholderData: keepPreviousData }).data ?? NO_ACTIONS;
}

export function speechOutputsOptions(connection: CoreConnection | undefined, settingsRevision: number | undefined) {
  return queryOptions({
    queryKey: [...connectionKey(connection), "speech-outputs", settingsRevision ?? null] as const,
    queryFn: connection && settingsRevision !== undefined
      ? ({ signal }) => listSpeechOutputs(connection, signal)
      : skipToken,
    staleTime: Infinity,
  });
}

/** Recheck first-entry setup against saved choices, including changes from another device. */
export function speechSetupOptions(connection: CoreConnection) {
  return queryOptions({
    queryKey: [...connectionKey(connection), "speech-outputs", "setup"] as const,
    queryFn: ({ signal }) => listSpeechOutputs(connection, signal),
    staleTime: 0,
  });
}

export function invalidateSpeechOutputs(client: QueryClient, connection: CoreConnection): Promise<void> {
  return client.invalidateQueries({ queryKey: [...connectionKey(connection), "speech-outputs"] });
}

const NO_SPEECH_OUTPUTS: readonly SpeechOutput[] = [];

/**
 * Active plugins' voices for voice mode in plugin order; empty while first loading or when none
 * are on. Like the action list, it keeps the previous voices across a settings change, so speech
 * in progress isn't cut off.
 */
export function useSpeechOutputList(): readonly SpeechOutput[] {
  const connection = useCoreConnection();
  const settingsRevision = useQuery({ ...settingsStateOptions(connection), select: (state) => state.revision }).data;
  return useQuery({ ...speechOutputsOptions(connection, settingsRevision), placeholderData: keepPreviousData }).data ?? NO_SPEECH_OUTPUTS;
}
