import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { desktopSharingStatusSchema, type CoreConnection, type DesktopSharingCommand } from "@promi/protocol";
import { Check, Copy, Eye, EyeOff, Laptop, LockKeyhole, Network, RotateCw } from "lucide-react";
import { useRef, useState } from "react";
import { useCoreConnection } from "../app-state-query.js";
import { SettingsIconButton } from "./SettingsSection.js";
import { Button } from "./ui/button.js";
import { Input } from "./ui/input.js";
import { Switch } from "./ui/switch.js";
import "./desktop-sharing.css";

async function requestSharing(connection: CoreConnection, command: DesktopSharingCommand) {
  const response = await fetch("promi-local://device/sharing", {
    method: "POST", credentials: "omit", redirect: "error", cache: "no-store",
    headers: { Authorization: "Bearer " + connection.token, "Content-Type": "application/json" },
    body: JSON.stringify(command),
  });
  if (!response.ok) throw new Error("Refresh remote access and try again.");
  return desktopSharingStatusSchema.parse(await response.json());
}

function RemoteAddress({ origin }: { origin: string }) {
  const [copied, setCopied] = useState(false);
  return <div className="remote-address">
    <code>{origin}</code>
    <SettingsIconButton label={copied ? "Copied" : "Copy address"} icon={copied ? Check : Copy}
      onClick={() => void navigator.clipboard.writeText(origin).then(() => setCopied(true), () => setCopied(false))} />
  </div>;
}

export function DesktopSharingSettings() {
  const connection = useCoreConnection();
  const client = useQueryClient();
  const queryKey = ["desktop-sharing", connection?.serverId] as const;
  const query = useQuery({ queryKey, retry: false, staleTime: 0,
    queryFn: connection ? () => requestSharing(connection, { action: "status" }) : skipToken });
  const status = query.data;
  const [port, setPort] = useState<string>();
  const [editing, setEditing] = useState(false);
  const [visible, setVisible] = useState(false);
  const [validPassword, setValidPassword] = useState(false);
  const password = useRef<HTMLInputElement>(null);
  const value = port ?? String(status?.httpsPort ?? 1337);
  const valid = /^\d{1,5}$/.test(value) && Number(value) > 0 && Number(value) <= 65535;
  const active = Boolean(status?.enabled || status?.origin);
  function resetForm() {
    setEditing(false);
    setValidPassword(false);
    setVisible(false);
  }
  const save = useMutation({
    retry: false,
    // Never store a password in mutation variables or cached settings.
    mutationFn: async () => {
      if (!connection || !status) throw new Error("Promi is still starting.");
      const revision = status.revision;
      const result = requestSharing(connection, active ? { action: "disable", revision } :
        { action: "enable", revision, httpsPort: Number(value), password: password.current?.value ?? "" });
      resetForm();
      return result;
    },
    onSuccess: result => {
      client.setQueryData(queryKey, result);
      if (result.state !== "error") setPort(undefined);
    },
    onError: () => void query.refetch(),
  });
  const busy = query.isFetching || save.isPending;
  const on = status?.state === "on";
  const problem = query.error || save.error;
  const state = save.isPending ? (active ? "Stopping…" : "Starting…") : !status ? (problem ? "Unavailable" : "Checking…") :
    status.state === "error" ? "Needs attention" : on ? "On" : "Off";
  return <section className="desktop-sharing" aria-label="Tailscale">
    <div className="remote-card">
      <div className="remote-heading">
        <span className="remote-dots" aria-hidden="true">{Array.from({ length: 9 }, (_, i) => <i key={i} />)}</span>
        <strong>Tailscale</strong>
        <span className="remote-badge" data-state={status?.state} role="status">{state}</span>
        <div className="remote-controls">
          <SettingsIconButton label="Refresh status" icon={RotateCw} disabled={busy}
            spinning={query.isFetching} onClick={() => { save.reset(); void query.refetch(); }} />
          <Switch aria-label="Remote access over Tailscale" checked={active} disabled={!status || busy || editing || (!active && !valid)}
            onCheckedChange={checked => { if (checked) setEditing(true); else save.mutate(); }} />
        </div>
      </div>
      {problem || status?.message ? <p role="alert">{problem ? "Couldn’t reach Promi. Refresh the status to try again." : status?.message}</p> : null}
      {on && status?.origin ? <RemoteAddress origin={status.origin} /> : null}
      <div className="remote-row">
        <Network size={18} aria-hidden="true" />
        <div><label htmlFor="remote-port">HTTPS port</label>
          <p>{!valid ? "Enter a port from 1 to 65535." : active ? "Turn off access to change the port." : "Choose an unused port on this Mac."}</p></div>
        <div className="remote-port"><Input id="remote-port" inputMode="numeric" maxLength={5} value={value}
          aria-invalid={!valid} disabled={active || busy} onChange={e => setPort(e.target.value)} /></div>
      </div>
      <div className="remote-row">
        <LockKeyhole size={18} aria-hidden="true" />
        <div><strong>Only you</strong>
          <p>{on ? status?.allowedLogin : "Your Tailscale account"} and a separate password are required.</p></div>
      </div>
      {editing && !active ? <form onSubmit={e => {
        e.preventDefault();
        if (valid && validPassword && !busy) save.mutate();
      }}>
        <label htmlFor="remote-password">Remote access password</label>
        <div className="remote-password">
          <Input autoFocus id="remote-password" type={visible ? "text" : "password"} maxLength={256}
            autoComplete="new-password" placeholder="At least 12 characters" ref={password}
            onChange={e => setValidPassword(e.target.value.trim().length >= 12)} />
          <SettingsIconButton label={visible ? "Hide password" : "Show password"} icon={visible ? EyeOff : Eye}
            onClick={() => setVisible(!visible)} />
        </div>
        <p>Use this password on your other devices. Promi forgets it when sharing stops.</p>
        <div className="remote-actions">
          <Button variant="ghost" type="button" onClick={resetForm}>Cancel</Button>
          <Button type="submit" disabled={!validPassword || !valid || busy}>Enable remote access</Button>
        </div>
      </form> : null}
      {status?.state === "error" && active ? <Button variant="outline" disabled={busy} onClick={() => save.mutate()}>Stop sharing and remove route</Button> : null}
    </div>
    <div className="remote-note"><Laptop size={18} aria-hidden="true" />
      <p>Keep this Mac awake. Turn on <strong>Run in Background</strong> in the Promi menu to stay connected with the window closed. Quitting Promi ends access.</p>
    </div>
  </section>;
}
