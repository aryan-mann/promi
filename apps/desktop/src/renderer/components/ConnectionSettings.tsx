import { reconnectMcpServer, signOutMcpConnection, updateMcpServerEnabled } from "@promi/client";
import { useEffect, useState } from "react";
import { ServiceSignIn } from "./ServiceSignIn.js";
import { Switch } from "./ui/switch.js";
import { SettingsIconButton, SettingsRow } from "./SettingsSection.js";
import type { CoreStateEnvelope } from "@promi/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { coreStateKey, settingsStateOptions, useCoreConnection } from "../app-state-query.js";

import { LogOut, RefreshCw, Search } from "lucide-react";
import { Input } from "./ui/input.js";
import { Button } from "./ui/button.js";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog.js";

type ConnectionStatus = "connected" | "waiting" | "disabled" | "error";

function humanizeConnectionName(value: string): string {
  return value
    .split(/[-_]+/u)
    .filter(Boolean)
    .map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
    .join(" ");
}

export function connectionDisplayName(
  serverName: string,
  pluginNames: ReadonlyMap<string, string>,
): string {
  const separator = serverName.indexOf("__");
  if (separator > 0) {
    const pluginId = serverName.slice(0, separator);
    const serverId = serverName.slice(separator + 2);
    const pluginName = pluginNames.get(pluginId);
    if (pluginName) {
      return serverId === "connections"
        ? pluginName
        : `${pluginName} · ${humanizeConnectionName(serverId)}`;
    }
  }
  return humanizeConnectionName(serverName);
}

export function connectionIndicatorStatus(
  disabled: boolean,
  runtimeStatus: string | undefined,
): ConnectionStatus {
  if (disabled) return "disabled";
  if (runtimeStatus === "connected") return "connected";
  if (runtimeStatus === "failed" || runtimeStatus === "blocked") return "error";
  return "waiting";
}

const labels = {
  connected: "Connected", disabled: "Disabled", blocked: "Blocked by a saved Vault credential", failed: "Connection failed",
  "needs-auth": "Sign in required", "not-connected": "Not connected",
};

function selectConnections(envelope: Extract<CoreStateEnvelope, { section: "settings" }>) {
  const names = new Map(envelope.state.plugins.map(p => [p.id, p.name]));
  return (envelope.state.connections ?? []).map(row => ({ ...row, displayName: connectionDisplayName(row.name, names), pluginName: row.plugin ? names.get(row.plugin) : undefined }));
}

/** A server starts off; the user turns it on here (and again after its definition changes). */
function ServerSwitch({ row, onError }: { row: ConnectionRow; onError(message: string): void }) {
  const on = row.pending ? row.pending !== "disconnecting" : row.status !== "disabled";
  const connection = useCoreConnection();
  const [busy, setBusy] = useState(false);
  async function toggle(next: boolean) {
    if (!connection || busy) return;
    setBusy(true); onError("");
    try { await updateMcpServerEnabled(connection, row.name, next, row.revision); }
    catch (cause) { onError(cause instanceof Error ? cause.message : "Could not change the connection."); }
    finally { setBusy(false); }
  }
  return <Switch checked={on} disabled={busy || !connection || row.pending === "disconnecting"} aria-label={`${row.displayName} on`} onCheckedChange={checked => void toggle(checked)} />;
}

type ConnectionRow = ReturnType<typeof selectConnections>[number];

/** One line under the name: where it comes from, then its state (and why it failed). */
function connectionSubtitle(row: ConnectionRow): string {
  const state = row.pending === "disconnecting" ? "Turning off…"
    : row.pending === "connecting" ? "Connecting…"
    : row.pending === "publishing" ? "Waiting for a pause in chat activity to make tools available…"
    : row.retryAt ? `Retrying at ${new Date(row.retryAt).toLocaleTimeString()}`
    : row.status === "connected" ? `Connected · ${row.toolCount} ${row.toolCount === 1 ? "tool" : "tools"}`
    : row.status === "disabled" ? (row.plugin || row.switchable ? "Off" : labels.disabled)
    : row.status === "failed" && row.error ? `${labels.failed}: ${row.error}`
    : labels[row.status];
  return row.plugin ? `${row.pluginName ?? row.plugin} plugin · ${state}` : state;
}

function ConnectionItem({ row }: { row: ConnectionRow }) {
  const [error, setError] = useState("");
  const [confirmation, setConfirmation] = useState<string>();
  const connection = useCoreConnection();
  const queryClient = useQueryClient();
  const action = useMutation({
    mutationFn: async ({ revision, signOut }: { revision: string; signOut?: boolean }) => {
      if (!connection) throw new Error("Promi is not connected");
      setError("");
      if (signOut) await signOutMcpConnection(connection, row.name, revision);
      else await reconnectMcpServer(connection, row.name, revision);
    },
    retry: false,
    onSuccess: () => setConfirmation(undefined),
    onSettled: () => {
      if (connection) void queryClient.invalidateQueries({ queryKey: coreStateKey(connection, "settings"), exact: true });
    },
  });
  const reconnect = row.status === "connected" ? "Reconnect" : "Retry";
  const busy = !connection || action.isPending || Boolean(row.pending) || row.signIn === "pending";
  return <SettingsRow semanticId="connection"
    title={<span className="connection-identity">
      <span aria-hidden="true" className={`connection-status-dot ${row.pending ? "waiting" : connectionIndicatorStatus(row.status === "disabled", row.status)}`} />
      {row.displayName}
    </span>}
    status={<>
      <p role="status">{connectionSubtitle(row)}</p>
      {!confirmation && action.error ? <p role="alert" className="settings-result error">{action.error.message}</p> : null}
      {error ? <p role="alert" className="settings-result error">{error}</p> : null}
    </>}
    control={<>
      {row.revision && row.status !== "disabled" && row.status !== "blocked" && !row.signIn ?
        <SettingsIconButton label={`${reconnect} ${row.displayName}`} icon={RefreshCw} spinning={!!row.pending}
          disabled={busy} onClick={() => { if (row.revision) action.mutate({ revision: row.revision }); }} /> : null}
      {row.oauthSignOut ?
        <SettingsIconButton label={`Sign out of ${row.displayName}`} icon={LogOut} disabled={busy}
          onClick={() => { action.reset(); setConfirmation(row.oauthSignOut); }} /> : null}
      {row.switchable ? <ServerSwitch row={row} onError={setError} /> : null}
    </>}>
    {row.signIn && !row.pending ? <ServiceSignIn key={row.revision} server={row.name} name={row.displayName} status={row.signIn} /> : null}
    <Dialog open={!!confirmation} onOpenChange={open => { if (!open && !action.isPending) setConfirmation(undefined); }}>
      <DialogContent showCloseButton={false}>
        <DialogTitle>Sign out of {row.displayName}?</DialogTitle>
        <DialogDescription>Promi will clear the saved sign-in for this service. You’ll stay signed in on its website.</DialogDescription>
        {action.error ? <p role="alert" className="settings-result error">{action.error.message}</p> : null}
        <div className="dialog-actions">
          <Button type="button" variant="outline" disabled={action.isPending} onClick={() => setConfirmation(undefined)}>Cancel</Button>
          <Button type="button" variant="destructive" disabled={busy || !confirmation || confirmation !== row.oauthSignOut}
            onClick={() => { if (confirmation) action.mutate({ revision: confirmation, signOut: true }); }}>{action.isPending ? "Working…" : "Sign out"}</Button>
        </div>
      </DialogContent>
    </Dialog>
  </SettingsRow>;
}

export function ConnectionSettings({ searchable = false }: { searchable?: boolean }) {
  const [search, setSearch] = useState("");
  const connection = useCoreConnection();
  const { data, error } = useQuery({ ...settingsStateOptions(connection), select: selectConnections });
  if (error && !data) return <p className="settings-card-empty error" role="alert">{error.message}</p>;
  if (!data) return <p className="settings-card-empty">Loading services…</p>;
  if (!data.length) return <p className="settings-card-empty">No services yet. Add one to your service configuration, then reload.</p>;
  const query = search.trim().toLowerCase();
  const rows = !query ? data : data.filter(row =>
    [row.displayName, row.pluginName, row.name, connectionSubtitle(row)].some(value => value?.toLowerCase().includes(query)));
  return <>
    {searchable ? <label className="relative">
      <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
      <Input className="pl-9" type="search" placeholder="Search services" aria-label="Search services" value={search} onChange={event => setSearch(event.target.value)} />
    </label> : null}
    <div className="connection-list">
      {rows.length ? rows.map(row => <ConnectionItem key={row.name} row={row} />) : <p className="settings-card-empty">No matching services</p>}
    </div>
  </>;
}

/** Always reachable, including while the active chat is being attached. */
export function ConnectionsDialog({ workspaceStatus, chatStatus }: {
  workspaceStatus: "connecting" | "connected" | "reconnecting";
  chatStatus: "connecting" | "connected" | "reconnecting";
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener("promi:open-connections", show);
    return () => window.removeEventListener("promi:open-connections", show);
  }, []);
  return <>
    {workspaceStatus === "reconnecting" ? <div className="banner" role="status">
      Workspace updates are reconnecting.
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>Connections</Button>
    </div> : null}
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="connections-dialog sm:max-w-lg">
        <DialogTitle>Connections</DialogTitle>
        <DialogDescription>Chat {chatStatus} · Workspace updates {workspaceStatus}</DialogDescription>
        <ConnectionSettings searchable />
      </DialogContent>
    </Dialog>
  </>;
}
