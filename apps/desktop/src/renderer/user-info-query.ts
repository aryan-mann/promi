import { fetchUserInfo } from "@promi/client";
import type { CoreConnection, CoreStateEnvelope } from "@promi/protocol";
import { queryOptions, skipToken, useQuery } from "@tanstack/react-query";
import { settingsStateOptions } from "./app-state-query.js";

const selectPersonalizationRevision = (envelope: Extract<CoreStateEnvelope, { section: "settings" }>) =>
  envelope.state.config.revisions["core.personalization"];

export function userInfoQueryOptions(connection: CoreConnection | undefined, revision: number | undefined) {
  const key = ["user-info", connection?.serverId, connection?.httpOrigin, revision] as const;
  return queryOptions({
    queryKey: key,
    queryFn: connection ? () => fetchUserInfo(connection) : skipToken,
    staleTime: Infinity,
    // Keep a mounted editor steady across a notes update, never across a core change.
    placeholderData: (previous, query) => query?.queryKey[1] === key[1] && query?.queryKey[2] === key[2] ? previous : undefined,
  });
}

export function useUserInfoQuery(connection: CoreConnection | undefined) {
  const settings = useQuery({ ...settingsStateOptions(connection), select: selectPersonalizationRevision });
  const options = userInfoQueryOptions(connection, settings.data);
  return { query: useQuery(options), key: options.queryKey };
}
