import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { desktopSharingStatusSchema, type CoreConnection, type DesktopSharingCommand, type DesktopSharingStatus } from "@promi/protocol";
import { Check, Copy, ExternalLink, Eye, EyeOff, Fingerprint, Globe, KeyRound, Laptop, RotateCw, Smartphone, Trash2 } from "lucide-react";
import { z } from "zod";
import { useEffect, useRef, useState } from "react";
import { useCoreConnection } from "../app-state-query.js";
import { SettingsIconButton } from "./SettingsSection.js";
import { Button } from "./ui/button.js";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog.js";
import { Input } from "./ui/input.js";
import { Switch } from "./ui/switch.js";
import "./desktop-sharing.css";

async function sendCommand(connection: CoreConnection, command: DesktopSharingCommand) {
  const response = await fetch("promi-local://device/sharing", {
    method: "POST", credentials: "omit", redirect: "error", cache: "no-store",
    headers: { Authorization: "Bearer " + connection.token, "Content-Type": "application/json" },
    body: JSON.stringify(command),
  });
  if (!response.ok) throw new Error("Refresh remote access and try again.");
  const result: unknown = await response.json();
  return result;
}

async function requestSharing(connection: CoreConnection, command: DesktopSharingCommand) {
  return desktopSharingStatusSchema.parse(await sendCommand(connection, command));
}

function CopyValue({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return <div className="remote-address">
    <code>{value}</code>
    <SettingsIconButton label={copied ? "Copied" : label} icon={copied ? Check : Copy}
      onClick={() => void navigator.clipboard.writeText(value).then(() => setCopied(true), () => setCopied(false))} />
  </div>;
}

function Passkeys({ connection, status, refresh, enable, disabled }: {
  connection: CoreConnection; status: DesktopSharingStatus; refresh(): void; enable(): void; disabled: boolean;
}) {
  const [pair, setPair] = useState<{ code: string; expires: number }>();
  const [waiting, setWaiting] = useState(status.enrolling);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const on = status.state === "on";
  const active = !!(status.enabled || status.origin);
  const count = status.passkeys.length;
  const pending = waiting || !!pair;
  const check = useQuery({
    queryKey: ["passkey-status", connection.serverId, status.revision, count],
    enabled: pending, gcTime: 0, retry: false, refetchInterval: pending ? 3000 : false,
    queryFn: async () => {
      const result = await requestSharing(connection, { action: "passkeyStatus", revision: status.revision });
      return result.passkeys.length;
    },
  });
  useEffect(() => {
    if (pending && check.data !== undefined && check.data !== count) refresh();
  }, [pending, check.data, count, refresh]);
  const blocked = busy || disabled || (active && !on);
  useEffect(() => {
    if (!pending) return;
    const until = pair?.expires ?? Date.now() + 120_000;
    const timer = window.setTimeout(() => { setPair(undefined); setWaiting(false); refresh(); }, Math.max(0, until - Date.now()));
    return () => window.clearTimeout(timer);
  }, [pending, pair, refresh]);

  async function run(command: DesktopSharingCommand) {
    setBusy(true);
    setFailed(false);
    try {
      const result = await sendCommand(connection, command);
      if (command.action === "pair") {
        setPair(z.object({ code: z.string(), expires: z.number() }).parse(result));
      } else if (command.action === "createPasskey") {
        setWaiting(true);
      } else {
        setPair(undefined);
        setWaiting(false);
        refresh();
      }
    } catch { setFailed(true); }
    finally { setBusy(false); }
  }
  const revision = status.revision;
  return <section className="remote-card remote-keys" aria-label="Passkeys">
    <div className="remote-heading">
      <Fingerprint size={21} aria-hidden="true" />
      <strong>Passkeys</strong>
      <span className="remote-badge">{count}</span>
      {!pending && !status.passkeysUnreadable ? <Button size="sm" variant="outline"
        className="ml-auto" aria-haspopup={on ? undefined : "dialog"} disabled={blocked || count >= 16}
        onClick={() => on ? void run({ action: "createPasskey", revision }) : enable()}>
        {count ? "Add passkey" : "Create passkey"}{on ? <ExternalLink aria-hidden="true" /> : null}
      </Button> : null}
    </div>
    <p>{!on ? "Create a passkey to sign in from your other devices over Tailscale." : status.passkeys.some(k => k.current)
      ? "Use your saved passkey on any device with the same password manager."
      : "Save a passkey in 1Password or another password manager."}</p>
    {status.passkeys.map((key, index) => <div key={key.tag} className="remote-row">
      <KeyRound size={17} aria-hidden="true" />
      <div className="min-w-0"><strong className="break-all">{key.site}</strong>
        <p>{key.created ? "Added " + new Date(key.created).toLocaleDateString() : "Saved passkey"} · {key.tag.slice(0, 6)}
          {on && !key.current ? " · Different address or account" : ""}</p></div>
      {!active ? <div className="ml-auto"><SettingsIconButton icon={Trash2} label={"Remove passkey " + (index + 1)}
        disabled={busy} onClick={() => {
          if (window.confirm("Remove this passkey from Promi? Your password manager keeps its copy.")) void run({ action: "removePasskey", revision, tag: key.tag });
        }} /></div> : null}
    </div>)}
    {status.passkeysUnreadable && !active ? <Button variant="outline" disabled={busy} onClick={() => {
      if (window.confirm("Remove all saved remote login passkeys from this Mac?")) void run({ action: "resetPasskeys", revision });
    }}>Reset passkeys</Button> : null}
    {failed ? <p role="alert">Couldn’t update passkeys. Check Tailscale and try again.</p> : null}
    {pending ? <div className="remote-pair">
      {pair ? <><p>Open the address below on your other device. Choose “I have a setup code” and enter this code within five minutes.</p>
        <CopyValue value={pair.code} label="Copy setup code" /></> :
        <p role="status">Finish in your browser, then approve the passkey in Promi on this Mac.</p>}
      <Button variant="ghost" disabled={busy} onClick={() => void run({ action: "cancelEnrollment", revision })}>Cancel setup</Button>
    </div> : on ? <Button variant="link" size="sm" className="px-0" disabled={blocked || count >= 16}
      onClick={() => void run({ action: "pair", revision })}>
      <Smartphone aria-hidden="true" />Create on another device
    </Button> : null}
    {on && count > 0 ? <p>Turn off sharing to remove a passkey.</p> : null}
  </section>;
}

export function DesktopSharingSettings() {
  const connection = useCoreConnection();
  const client = useQueryClient();
  const queryKey = ["desktop-sharing", connection?.serverId] as const;
  const query = useQuery({ queryKey, retry: false, staleTime: 0, refetchOnWindowFocus: true,
    queryFn: connection ? () => requestSharing(connection, { action: "status" }) : skipToken });
  const status = query.data;
  const [port, setPort] = useState<string>();
  const [editing, setEditing] = useState<"share" | "create" | null>(null);
  const [visible, setVisible] = useState(false);
  const [fallback, setFallback] = useState(false);
  const [validPassword, setValidPassword] = useState(false);
  const password = useRef<HTMLInputElement>(null);
  const value = port ?? String(status?.httpsPort ?? 1337);
  const valid = /^\d{1,5}$/.test(value) && Number(value) > 0 && Number(value) <= 65535;
  const active = Boolean(status?.enabled || status?.origin);
  function resetForm() {
    setFallback(false);
    setEditing(null);
    setValidPassword(false);
    setVisible(false);
  }
  const save = useMutation({
    retry: false,
    mutationFn: async () => {
      if (!connection || !status) throw new Error("Promi is still starting.");
      const revision = status.revision;
      const create = editing === "create";
      const result = requestSharing(connection, active ? { action: "disable", revision } :
        { action: "enable", revision, httpsPort: Number(value), ...(fallback ? { password: password.current?.value ?? "" } : {}) });
      const next = await result;
      if (create && next.state === "on") {
        try { return await requestSharing(connection, { action: "createPasskey", revision: next.revision }); }
        catch (error) { client.setQueryData(queryKey, next); throw error; }
      }
      return next;
    },
    onSuccess: result => {
      client.setQueryData(queryKey, result);
      if (result.state !== "error") setPort(undefined);
    },
    onError: () => void query.refetch(),
    onSettled: resetForm,
  });
  const busy = query.isFetching || save.isPending;
  const on = status?.state === "on";
  const problem = query.error || save.error;
  const state = save.isPending ? (active ? "Stopping…" : "Starting…") : !status ? (problem ? "Unavailable" : "Checking…") :
    status.state === "error" ? "Needs attention" : on ? "On" : "Off";
  const creating = editing === "create";
  const confirmation = editing && !active ? <form aria-busy={save.isPending} onSubmit={e => {
    e.preventDefault();
    if (valid && (!fallback || validPassword) && !busy) save.mutate();
  }}>
    {!creating ? <p>Allow remote access to your chats, files and tools.</p> : null}
    <div className="remote-row remote-fallback">
      <label htmlFor="remote-fallback">Allow a fallback password</label>
      <Switch id="remote-fallback" disabled={save.isPending} checked={fallback} onCheckedChange={checked => { setFallback(checked); setValidPassword(false); }} />
    </div>
    {fallback ? <><label htmlFor="remote-password">Password for this session</label>
      <div className="remote-password">
        <Input autoFocus readOnly={save.isPending} id="remote-password" type={visible ? "text" : "password"} maxLength={256}
          autoComplete="new-password" placeholder="At least 12 characters" ref={password}
          onChange={e => setValidPassword(e.target.value.trim().length >= 12)} />
        <SettingsIconButton label={visible ? "Hide password" : "Show password"} icon={visible ? EyeOff : Eye}
          onClick={() => setVisible(!visible)} />
      </div>
      <p>Expires when sharing stops. Your passkeys stay saved.</p></> : null}
    <div className="remote-actions">
      <Button variant="ghost" type="button" disabled={save.isPending} onClick={resetForm}>Cancel</Button>
      <Button type="submit" disabled={(fallback && !validPassword) || !valid || busy || !status}>
        {save.isPending ? "Enabling…" : creating ? <>Enable &amp; open browser <ExternalLink aria-hidden="true" /></> : "Enable remote access"}
      </Button>
    </div>
  </form> : null;
  return <div className="desktop-sharing">
    <Dialog open={creating && !active} onOpenChange={open => { if (!open && !save.isPending) resetForm(); }}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] gap-1 overflow-y-auto rounded-2xl p-6 shadow-xl sm:max-w-md"
        showCloseButton={false} data-semantic-id="passkey-sharing-confirmation">
        <DialogHeader className="gap-3">
          <DialogTitle className="flex items-center gap-2 text-lg font-semibold leading-tight">
            <Fingerprint aria-hidden="true" className="size-5 shrink-0 text-primary" />
            Enable remote access?
          </DialogTitle>
          <DialogDescription className="leading-relaxed">
            Your devices will be able to access Promi’s chats, files and tools over Tailscale on port <strong>{value}</strong> after sign-in.
          </DialogDescription>
          <p className="leading-relaxed">Your browser will open so you can save a passkey in 1Password or another password manager.</p>
        </DialogHeader>
        {confirmation}
      </DialogContent>
    </Dialog>
    {status && connection ? <Passkeys connection={connection} key={status.revision + ":" + status.passkeys.length}
      status={status} refresh={query.refetch} disabled={busy || !!editing || !valid}
      enable={() => setEditing("create")} /> : null}
    <section className="remote-card" aria-label="Tailscale">
      <div className="remote-heading">
        <span className="remote-dots" aria-hidden="true">{Array.from({ length: 9 }, (_, i) => <i key={i} />)}</span>
        <strong>Tailscale</strong>
        <span className="remote-badge" data-state={status?.state} role="status">{state}</span>
        <div className="remote-controls">
          <SettingsIconButton label="Refresh status" icon={RotateCw} disabled={busy}
            spinning={query.isFetching} onClick={() => { save.reset(); void query.refetch(); }} />
          <Switch aria-label="Remote access over Tailscale" checked={active} disabled={!status || busy || !!editing || (!active && !valid)}
            onCheckedChange={checked => { if (checked) setEditing("share"); else save.mutate(); }} />
        </div>
      </div>
      {problem || status?.message ? <p role="alert">{problem ? "Refresh access to check whether sharing is on. You can retry passkey setup here." : status?.message}</p> : null}
      {on && status?.origin ? <CopyValue value={status.origin} label="Copy address" /> : null}
      <div className="remote-row">
        <Globe size={18} aria-hidden="true" />
        <div><label htmlFor="remote-port">HTTPS port</label>
          <p>{!valid ? "Enter a port from 1 to 65535." : active ? "Turn off access to change the port." : "Only your Tailscale account can connect."}</p></div>
        <div className="remote-port"><Input id="remote-port" inputMode="numeric" maxLength={5} value={value}
          aria-invalid={!valid} disabled={active || busy} onChange={e => setPort(e.target.value)} /></div>
      </div>
      {active ? <div className="remote-row"><KeyRound size={18} aria-hidden="true" />
        <div><strong>Password fallback · {status?.passwordEnabled ? "On" : "Off"}</strong>
          <p>Stop and restart sharing to change the fallback password.</p></div></div> : null}
      {!active && editing !== "share" ? <div className="remote-row">
        <KeyRound size={18} aria-hidden="true" />
        <div><strong>Password fallback</strong><p>Optional for this sharing session.</p></div>
        <Button variant="outline" size="sm" className="ml-auto" disabled={busy || !valid} onClick={() => {
          setEditing("share"); setFallback(true);
        }}>Set password</Button>
      </div> : null}
      {editing === "share" ? confirmation : null}
      {status?.state === "error" && active ? <Button variant="outline" disabled={busy} onClick={() => save.mutate()}>Stop sharing and remove route</Button> : null}
    </section>
    <div className="remote-note"><Laptop size={18} aria-hidden="true" />
      <p>Keep this Mac awake. Use <strong>Run in Background</strong> to stay connected with the window closed. Quitting Promi ends access.</p>
    </div>
  </div>;
}
