import type { CoreStateEnvelope, ManagedPlugin, PluginState } from "@promi/protocol";
import { runPluginLifecycle, updatePlugin } from "@promi/client";
import { useMutation, useQuery, useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import { useState } from "react";
import { coreStateKey, settingsStateOptions, useCoreConnection } from "../app-state-query.js";
import { localPluginsOptions, type LocalPluginActionName } from "../local-plugins.js";
import { PluginInstallCard } from "./PluginInstallCard.js";
import { Button } from "./ui/button.js";

export const DEFERRED_PLUGIN_MESSAGE = "Saved. Reload resources to apply.";
export const pluginInstallKey = ["plugin-install"] as const;
type Action = "enable" | Exclude<LocalPluginActionName, "remove">;
const labels = { enable: "Turn on", activate: "Install", restore: "Restore", rollback: "Roll back" };
const selectPlugins = (envelope: Extract<CoreStateEnvelope, { section: "settings" }>) => envelope.state.plugins;

function selectedCopy(action: Action, managed?: ManagedPlugin) {
  if (action === "activate") return managed?.pending;
  if (action === "rollback") return managed?.previous;
  return managed?.current;
}

/** Keep the reviewed choice and its list position, not a second source of readiness. */
export function pluginInstallTarget(id: string, action: Action, row?: PluginState, managed?: ManagedPlugin) {
  // A disabled retained copy may share its id with a built-in successor.
  const local = action === "enable" && !managed?.enabled ? undefined : managed;
  return { id, action, row, copy: selectedCopy(action, local), data: local?.data };
}

export function PluginInstall({ target, reload, onClose }: {
  target: ReturnType<typeof pluginInstallTarget>;
  reload: UseMutationResult<void, Error, string>;
  onClose(): void;
}) {
  const { id, row, action, copy, data } = target;
  const connection = useCoreConnection();
  const client = useQueryClient();
  const settings = useQuery({ ...settingsStateOptions(connection), select: selectPlugins });
  const local = useQuery(localPluginsOptions(connection));
  const plugin = settings.data?.find(item => item.id === id);
  const managed = local.data?.find(item => item.plugin === id);
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState(false);
  const install = useMutation({
    mutationKey: [...pluginInstallKey, id],
    retry: false,
    networkMode: "always",
    mutationFn: async (acceptRisk: boolean) => {
      if (!connection) throw new Error("Promi is not connected");
      if (action === "enable") {
        await updatePlugin(connection, id, { preference: "enabled" });
        return;
      }
      if (!copy) throw new Error("Review the current plugin copy first.");
      const result = await runPluginLifecycle(connection, {
        reviewed: { id: copy.id, data: data ? { version: data.version, copy: data.copy } : null },
        action, plugin: id, ...(acceptRisk ? { acceptDataDowngrade: true } : {}),
      });
      if (result && typeof result === "object" && "message" in result && typeof result.message === "string") return result.message;
    },
    // Even a lost response can follow a committed change. Check both publication and copy selection.
    onSettled: async () => {
      if (connection) await client.invalidateQueries({ queryKey: coreStateKey(connection, "settings") });
    },
  });
  const name = row?.name ?? id;
  const title = copy?.version ? `${name} · v${copy.version}` : name;
  const current = selectedCopy(action, managed);
  const sameSource = action !== "enable" || (plugin?.name === name && plugin.source === row?.source
    && (managed?.enabled ? managed.current?.id : undefined) === copy?.id);
  const matchesReview = action === "enable"
    ? sameSource && plugin?.canDisable && !plugin.restyles && !plugin.enabled
    : copy && current?.id === copy.id && data?.version === managed?.data?.version && data?.copy === managed?.data?.copy
      && (action !== "restore" || !managed?.enabled);
  const published = sameSource && plugin?.enabled && plugin.status === "enabled" && (!copy || (managed?.enabled && managed.current?.id === copy.id));
  const needsCopy = action !== "enable" || !!copy;
  const stale = !connection || settings.isPlaceholderData || settings.isError || !settings.data
    || (needsCopy && (!local.data || local.isError));
  const reloading = reload.isPending && reload.variables === id;
  const error = (reload.variables === id && reload.error) || install.error;
  const risk = action !== "enable" && matchesReview && !install.variables && data && (copy?.dataVersion ?? 0) < data.version
    && install.error?.message.includes("confirm the data risk");
  const details = <>
    <strong>{name === id ? id : `${name} · ${id}`}</strong>
    {row ? <span>{row.source} · {row.description}</span> : null}
    {copy ? <><span>{copy.source}</span><span>Copy: {copy.id}</span></> : null}
    <span>Turning this plugin off revokes its code approval. It won’t undo earlier actions.</span>
    {error ? <span>{error.message}</span> : null}
  </>;
  const close = (label: string) => <Button type="button" size="sm" variant="ghost" onClick={onClose}>{label}</Button>;
  const check = <Button type="button" size="sm" variant="outline" disabled={!connection || checking} onClick={async () => {
    setChecking(true);
    const [state, copies] = await Promise.all([settings.refetch(), needsCopy ? local.refetch() : undefined]);
    if (state.isSuccess && (!copies || copies.isSuccess)) {
      setChecked(true);
      if (reload.variables === id) reload.reset();
    }
    setChecking(false);
  }}>Check status</Button>;
  const review = <Button type="button" size="sm" variant="outline" onClick={() => {
    setChecked(false);
    install.reset();
  }}>Review again</Button>;
  const reloadButton = <Button type="button" size="sm" disabled={reload.isPending} onClick={() => reload.mutate(id)}>Reload resources</Button>;
  const props = { title, details };
  if (install.isPending || reloading || checking || (!stale && managed?.applyPending)) {
    return <PluginInstallCard {...props} phase="pending">
      {checking ? "Checking status…" : reloading ? "Reloading resources…" : managed?.applyPending ?? (action === "activate" ? "Installing…" : "Applying change…")}
    </PluginInstallCard>;
  }
  if (stale) return <PluginInstallCard {...props} phase="error" actions={<>{close("Close")}{check}</>}>
    Couldn’t check this plugin. Check its status before trying again.
  </PluginInstallCard>;
  if (risk) return <PluginInstallCard {...props} phase="error" actions={<>{close("Cancel")}
    <Button type="button" variant="destructive" size="sm" onClick={() => install.mutate(true)}>Accept the data risk and continue</Button>
  </>}>{install.error?.message}</PluginInstallCard>;
  if (error && (!checked || reload.error)) return <PluginInstallCard {...props} phase="error" actions={<>{close("Close")}{check}</>}>
    Couldn’t confirm the change. Check status before trying again.
  </PluginInstallCard>;
  if (plugin?.status === "installing") {
    const deferred = plugin.message === DEFERRED_PLUGIN_MESSAGE;
    return <PluginInstallCard {...props} phase={deferred ? "deferred" : "pending"} actions={<>{close("Close")}{deferred ? reloadButton : null}</>}>
      {deferred ? "Saved. Reload resources to apply the change." : plugin.message ?? "Applying change…"}
    </PluginInstallCard>;
  }
  if (published && (!install.isIdle || action === "enable")) return <PluginInstallCard {...props} phase="ready" actions={close("Done")}>
    {install.data ?? "Ready to use."}
  </PluginInstallCard>;
  if (!matchesReview || !install.isIdle) {
    const retryLoad = plugin?.status === "unavailable" && plugin.preference !== "disabled" && (!copy || managed?.current?.id === copy.id);
    return <PluginInstallCard {...props} phase="error" actions={<>{close("Close")}{retryLoad ? reloadButton : matchesReview ? review : check}</>}>
      {plugin?.message ?? (matchesReview ? "Not applied. Review the plugin before trying again." : "The plugin changed. Check the current version in Plugins.")}
    </PluginInstallCard>;
  }
  return <PluginInstallCard {...props} phase="review" actions={<>{close("Cancel")}
    <Button type="button" size="sm" disabled={reload.isPending} onClick={() => install.mutate(false)}>{labels[action]}</Button>
  </>}>
    <span>{copy?.source ?? row?.source}</span>
    <span>Its code runs with your account’s access to files and services. Page, tool and key permissions stay separate.</span>
    {copy?.stylesheet ? <span>Changes how Promi looks.</span> : null}
    {row?.condition ? <span>{row.condition.message}</span> : null}
    {copy?.dataVersion && copy.dataVersion > (data?.version ?? 0) ? <span>Switching back keeps the newer data format.</span> : null}
  </PluginInstallCard>;
}
