import { fetchVaultKeys, fetchVaultStatus } from "@promi/client";
import type { CoreConnection } from "@promi/protocol";
import { queryOptions, skipToken, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { coreStateKey, useCoreConnection } from "./app-state-query.js";

export function vaultMetadataPrefix(connection: CoreConnection) {
  return [...coreStateKey(connection, "settings"), "private-vault"] as const;
}

export async function clearVaultKeyMetadata(client: QueryClient, connection: CoreConnection) {
  const queryKey = [...vaultMetadataPrefix(connection), "keys"];
  await client.cancelQueries({ queryKey });
  client.removeQueries({ queryKey });
}

export function vaultStatusOptions(connection: CoreConnection | undefined, client: QueryClient) {
  return queryOptions({
    queryKey: connection ? [...vaultMetadataPrefix(connection), "status"] : ["private-vault", "pending", "status"],
    queryFn: connection ? async () => {
      const status = await fetchVaultStatus(connection);
      if (status.state !== "unlocked") await clearVaultKeyMetadata(client, connection);
      return status;
    } : skipToken,
    retry: false,
    gcTime: 0,
  });
}

/** Metadata only. Private writes deliberately never enter the mutation cache. */
export function useVaultMetadata() {
  const connection = useCoreConnection();
  const client = useQueryClient();
  const status = useQuery(vaultStatusOptions(connection, client));
  const unlocked = status.data?.state === "unlocked";
  const keys = useQuery(queryOptions({
    queryKey: connection
      ? [...vaultMetadataPrefix(connection), "keys", status.data?.epoch]
      : ["private-vault", "pending", "keys"],
    queryFn: connection && unlocked ? () => fetchVaultKeys(connection) : skipToken,
    retry: false,
    gcTime: 0,
  }));
  return { connection, status, keys, client };
}

export function refreshVaultMetadata(client: QueryClient, connection: CoreConnection) {
  // The existing settings invalidation also reaches these queries in other windows.
  return client.invalidateQueries({ queryKey: coreStateKey(connection, "settings") });
}
