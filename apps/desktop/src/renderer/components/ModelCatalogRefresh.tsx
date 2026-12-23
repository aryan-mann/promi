import { refreshModelCatalog } from "@promi/client";
import type { ModelCatalogRefreshResult } from "@promi/protocol";
import { useIsMutating, useMutation, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { SettingsIconButton } from "./SettingsSection.js";
import { coreStateKey, useCoreConnection } from "../app-state-query.js";
import { Button } from "./ui/button.js";

const mutationKey = ["model-catalog-refresh"];

export function modelRefreshSummary(result: ModelCatalogRefreshResult): string {
  if (result.providers.length === 1) {
    const provider = result.providers[0];
    if (provider) return provider.message ?? "Model list refreshed.";
  }
  const count = (status: "refreshed" | "failed" | "skipped") => result.providers.filter(p => p.status === status).length;
  const failed = result.providers.filter(p => p.status === "failed").map(p => p.name);
  return `${count("refreshed")} refreshed, ${count("skipped")} skipped (offline, not connected or no online list).${failed.length ? ` Failed: ${failed.join(", ")}. Cached lists kept.` : ""}`;
}

/** Shared by provider setup/settings and ranked Model Selector; no provider-specific branches. */
export function ModelCatalogRefresh({ provider, compact = false }: { provider?: { id: string; name: string }; compact?: boolean }) {
  const connection = useCoreConnection();
  const client = useQueryClient();
  const refreshing = useIsMutating({ mutationKey }) > 0;
  const refresh = useMutation({
    mutationKey,
    mutationFn: () => {
      if (!connection) throw new Error("Promi is not connected");
      return refreshModelCatalog(connection, provider ? { provider: provider.id } : {});
    },
    onSuccess: () => {
      if (connection) void client.invalidateQueries({ queryKey: coreStateKey(connection, "models") });
    },
  });
  return <div className="flex flex-col items-end gap-1" data-semantic-id="model-catalog-refresh">
    {compact ? <SettingsIconButton label={refresh.isPending ? "Refreshing…" : provider ? `Refresh ${provider.name} models` : "Refresh all model lists"}
      icon={RefreshCw} spinning={refresh.isPending} disabled={!connection || refreshing} onClick={() => refresh.mutate()} /> :
    <Button type="button" size="sm" variant="outline" disabled={!connection || refreshing}
      aria-label={provider ? `Refresh ${provider.name} models` : "Refresh all model lists"}
      onClick={() => refresh.mutate()}>
      <RefreshCw className={refresh.isPending ? "spin" : undefined} aria-hidden="true" />
      {refresh.isPending ? "Refreshing…" : provider ? "Refresh" : "Refresh all"}
    </Button>}
    {refresh.data ? <small role="status" className="model-provider-auth">{modelRefreshSummary(refresh.data)}</small> : null}
    {refresh.error ? <small role="alert" className="model-oauth-error">{refresh.error.message}</small> : null}
  </div>;
}
