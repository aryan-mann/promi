import type { CoreConnection, VaultStatus } from "@promi/protocol";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Fingerprint, KeyRound } from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";
import { z } from "zod";
import { refreshVaultMetadata } from "../vault-query.js";
import { Button } from "./ui/button.js";
import { Input } from "./ui/input.js";
import { Label } from "./ui/label.js";

export function hasMacKeychain() {
  return typeof window !== "undefined" && !!window.promi && window.location.protocol === "file:" && navigator.platform.startsWith("Mac");
}

async function request(connection: CoreConnection, body: object) {
  const response = await fetch("promi-local://device/vault", {
    method: "POST", credentials: "omit", redirect: "error", cache: "no-store",
    headers: { Authorization: "Bearer " + connection.token, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error();
  return z.union([z.object({ saved: z.boolean() }), z.object({ cancelled: z.literal(true) })]).parse(await response.json());
}

type Props = { connection: CoreConnection; status?: VaultStatus; children?: ReactNode };

export function MacVault({ connection, status, children }: Props) {
  const client = useQueryClient();
  const id = useId();
  const password = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState(false);
  const vaultId = status?.vaultId;
  const queryKey = ["mac-vault", connection.serverId, vaultId] as const;
  const query = useQuery({ queryKey, enabled: !!vaultId, retry: false,
    queryFn: async () => {
      const result = await request(connection, { action: "status", vaultId });
      return "saved" in result && result.saved;
    },
  });
  const manage = status?.state === "unlocked";
  const saved = query.data;
  const action = !status ? "setup" : saved ? (manage ? "forget" : "unlock") : "remember";
  const prompt = action === "remember" || action === "forget";
  const label = { setup: "Create Vault with Keychain", unlock: "Unlock with Keychain",
    remember: "Enable Keychain", forget: "Remove from Keychain" }[action];

  async function submit() {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const result = request(connection, { action, vaultId, epoch: status?.epoch,
        ...(prompt ? { password: password.current?.value } : {}) });
      if (password.current) password.current.value = "";
      const done = await result;
      if ("cancelled" in done) return;
      if (vaultId) client.setQueryData(queryKey, done.saved);
      setEditing(false);
      await refreshVaultMetadata(client, connection);
    } catch {
      setFailed(true);
      if (action === "setup") await refreshVaultMetadata(client, connection);
    } finally { setBusy(false); }
  }

  if (vaultId && query.isPending) return <p role="status">Checking Keychain…</p>;
  if (query.isError) return <><p role="alert">Keychain is unavailable.</p>{children}</>;
  return <div className="vault-form">
    {!manage ? <h3>{status ? "Unlock your Vault" : "Set up your Vault"}</h3> : null}
    <p className="vault-hint">{action === "setup" ? "Use this Mac’s Keychain and save a recovery code. No password to create."
      : action === "remember" ? "Enter your existing Vault password once to use Keychain on this Mac."
      : action === "forget" ? "Keychain unlock is on. Removing it requires your recovery password or code."
      : "Use Touch ID when available, or confirm on this Mac."}</p>
    {prompt && (!manage || editing) ? (
      <form className="vault-form" autoComplete="off" onSubmit={event => { event.preventDefault(); void submit(); }}>
        <Label htmlFor={id}>Vault password or recovery code</Label>
        <Input type="password" id={id} autoComplete="off" ref={password} disabled={busy} required maxLength={1024} />
        <div className="vault-actions">
          <Button type="submit" disabled={busy}>{label}</Button>
          {manage ? <Button type="button" variant="ghost" disabled={busy} onClick={() => setEditing(false)}>Cancel</Button> : null}
        </div>
      </form>
    ) : <div className="vault-actions"><Button type="button" variant={manage ? "outline" : "default"} disabled={busy}
      onClick={() => { if (prompt) setEditing(true); else void submit(); }}>
      {action === "unlock" ? <Fingerprint /> : <KeyRound />}{busy ? "Working…" : label}
    </Button></div>}
    {failed ? <p role="alert">Couldn’t complete this step. Check Keychain access or use your recovery password or code.</p> : null}
    {children ? <details><summary className="cursor-pointer">{!status ? "Set a password instead" : "Use password or recovery code instead"}</summary>
      {children}</details> : null}
  </div>;
}
