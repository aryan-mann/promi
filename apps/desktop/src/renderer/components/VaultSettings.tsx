import { hasMacKeychain, MacVault } from "./MacVault.js";
import { canEnterVaultSecrets, lockVault, setVaultAutoLock } from "@promi/client";
import { vaultAutoLockSchema, type CoreConnection, type VaultAutoLock, type VaultStatus } from "@promi/protocol";
import { useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState, type ReactNode } from "react";
import { clearVaultKeyMetadata, refreshVaultMetadata, useVaultMetadata } from "../vault-query.js";
import { enrollVaultHardware, vaultHardwareAvailable } from "../vault-hardware.js";
import { VaultPasswordUnlock } from "./VaultPasswordUnlock.js";
import { VaultEntries } from "./VaultEntries.js";
import { VaultSetup } from "./VaultSetup.js";
import { PrivateCredentialSlotsPanel } from "./PrivateCredentialSlotsPanel.js";
import { usePrivateForm, useVaultPrivateAction } from "./vault-private-action.js";
import { Button } from "./ui/button.js";
import { Input } from "./ui/input.js";
import { Label } from "./ui/label.js";
import { RadioGroup, RadioGroupItem } from "./ui/radio-group.js";
import { SettingsIconButton } from "./SettingsSection.js";
import "../vault.css";
import { ChevronDown, Lock, RotateCw, Shield, Unlock } from "lucide-react";

export function VaultSettings() {
  const { connection, status, client } = useVaultMetadata();
  const action = useVaultPrivateAction();
  const state = status.data;
  const activeServices = state?.activeServices ?? 0;
  const lockAll = activeServices > 0;
  const lock = connection && (state?.state === "unlocked" || lockAll) ? <Button size="sm" variant="outline" aria-label={action.busy ? "Locking vault…" : lockAll ? "Lock Vault and disconnect authorized services" : "Lock vault"} disabled={action.busy} onClick={() => {
    void action.run(async () => {
      // Drop the list immediately and cancel any older in-flight metadata response.
      await clearVaultKeyMetadata(client, connection);
      await lockVault(connection);
      await refreshVaultMetadata(client, connection);
    });
  }}><Lock aria-hidden="true" />{action.busy ? "Locking…" : lockAll ? "Lock all" : "Lock"}</Button> : null;
  const statusLabel = !connection ? "Connecting to Promi…" : status.isPending ? "Loading vault…" : status.isError ? "Could not load the vault."
    : state?.state === "unlocked" ? "Unlocked" : state?.state === "locked" ? "Locked" : "Not set up";
  return <div className="vault-panel" data-semantic-id="credentials-vault-settings">
    <header className="vault-heading">
      <div className="vault-heading-icon"><Shield aria-hidden="true" /></div>
      <div className="vault-heading-text"><h2>Vault</h2><p>Saved keys are encrypted and never shown again.</p></div>
      <div className="vault-status" data-semantic-id="vault-status">
        <span className="vault-state" data-unlocked={state?.state === "unlocked" || undefined} role="status">
          {state?.state === "unlocked" ? <Unlock aria-hidden="true" /> : state?.state === "locked" ? <Lock aria-hidden="true" /> : null}{statusLabel}
        </span>
        {status.isError ? <SettingsIconButton label="Try again" icon={RotateCw} onClick={() => { void status.refetch(); }} /> : lock}
      </div>
    </header>
    {!canEnterVaultSecrets() ? <p role="alert" className="vault-notice">Use HTTPS or this device’s local Promi address to enter private details.</p> : null}
    {state?.state === "locked" && lockAll ? <p className="vault-hint" role="status">
      Vault auto-locked. {activeServices === 1 ? "One authorized connection can" : `${activeServices} authorized connections can`} still refresh. Choose Lock all to disconnect.
    </p> : null}
    {connection && state ? state.state === "not-configured"
      ? <div className="vault-gate"><VaultSetup connection={connection} /></div>
      : state.state === "locked"
        ? <div className="vault-gate"><VaultPasswordUnlock key={`${state.vaultId}:${state.epoch}`} connection={connection} status={state} /></div>
        : <VaultEntries key={`${state.vaultId}:${state.epoch}`} />
    : null}
    {connection && state ? <div className="vault-secondary">
      {state.state === "unlocked" ? <VaultAutoLockSettings connection={connection} status={state} /> : null}
      <VaultDisclosure title="Where keys are used" description="Review destinations and choose a key">
        <PrivateCredentialSlotsPanel />
      </VaultDisclosure>
      {state.state === "unlocked" && hasMacKeychain() ? <VaultDisclosure title="Mac Keychain" description="Manage unlock on this Mac">
        <MacVault connection={connection} status={state} />
      </VaultDisclosure> : state.state === "unlocked" ? <VaultDisclosure key={`hardware:${state.vaultId}:${state.epoch}`} title="Passkey"
        description={state.hardwareEnrolled ? "Set up" : "Not set up"}>
        <VaultHardwareEnrollment connection={connection} status={state} />
      </VaultDisclosure> : null}
    </div> : null}
    {action.error ? <p role="alert" className="settings-footnote">{action.error}</p> : null}
  </div>;
}

const lockLabels: Record<VaultAutoLock, string> = {
  "5m": "5 minutes", "30m": "30 minutes", "1h": "1 hour", "8h": "8 hours", restart: "Until Promi restarts",
};

function VaultAutoLockSettings({ connection, status }: { connection: CoreConnection; status: VaultStatus }) {
  const client = useQueryClient();
  const action = useVaultPrivateAction();
  const id = useId();
  const current = status.autoLock ?? "5m";
  return <VaultDisclosure title="Auto-lock" description={lockLabels[current]}>
    <p id={id} className="vault-hint">Lock after this long without using a saved key. This applies to all devices. Authorized MCP connections can still refresh after auto-lock. Lock all disconnects them.</p>
    <RadioGroup aria-label="Auto-lock Vault" aria-describedby={id} className="vault-choice" disabled={action.busy} value={current} onValueChange={value => {
      const next = vaultAutoLockSchema.safeParse(value);
      if (!next.success || next.data === current) return;
      void action.run(async () => {
        try { await setVaultAutoLock(connection, next.data, status); }
        finally { await refreshVaultMetadata(client, connection); }
      });
    }}>
      {vaultAutoLockSchema.options.map(option => <Label key={option} htmlFor={`${id}-${option}`}>
        <RadioGroupItem id={`${id}-${option}`} value={option} />{lockLabels[option]}
      </Label>)}
    </RadioGroup>
    {current === "restart" ? <p className="vault-hint">Closing the browser won’t lock Vault. Lock it here when you’re done.</p> : null}
    {action.error ? <p role="alert">{action.error}</p> : null}
  </VaultDisclosure>;
}

/** Secondary panels and their private input fields are only mounted while open. */
function VaultDisclosure({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return <div className="vault-disclosure">
    <button type="button" className="vault-disclosure-toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
      <span><strong>{title}</strong><span>{description}</span></span><ChevronDown aria-hidden="true" />
    </button>
    <div id={id} className="vault-disclosure-body" hidden={!open}>{open ? children : null}</div>
  </div>;
}

function VaultHardwareEnrollment({ connection, status }: { connection: CoreConnection; status: VaultStatus }) {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [type, setType] = useState<"passkey" | "security-key">("passkey");
  const action = useVaultPrivateAction();
  const form = usePrivateForm();
  const password = useRef<HTMLInputElement>(null);
  const id = useId();
  return <section className="vault-hardware" data-semantic-id="vault-hardware">
    <p className="vault-hint">Keep your recovery password in case you lose access to your passkey.</p>
    {!vaultHardwareAvailable() ? <p>Passkey encryption is unavailable here. Use your recovery password.</p> : !open ? <Button variant="outline" disabled={!canEnterVaultSecrets()} onClick={() => setOpen(true)}>{status.hardwareEnrolled ? "Replace passkey" : "Add passkey"}</Button> : <form ref={form.ref} className="vault-form" autoComplete="off" onSubmit={(event) => {
      event.preventDefault();
      void action.run(async (signal) => {
        await enrollVaultHardware(connection, password.current?.value ?? "", status.epoch, type, signal);
        if (!signal.aborted) setOpen(false);
        void refreshVaultMetadata(client, connection);
      }, event.currentTarget);
    }}>
      <RadioGroup aria-label="Where to save your passkey" disabled={action.busy} value={type} onValueChange={(value) => {
        if (value === "passkey" || value === "security-key") setType(value);
      }} className="vault-choice">
        <Label htmlFor={`${id}-passkey`}><RadioGroupItem id={`${id}-passkey`} value="passkey" /> This device or password manager</Label>
        <Label htmlFor={`${id}-security-key`}><RadioGroupItem id={`${id}-security-key`} value="security-key" /> Security key</Label>
      </RadioGroup>
      <Label htmlFor={id}>Confirm recovery password</Label>
      <Input id={id} ref={password} type="password" required maxLength={1024} autoComplete="off" disabled={action.busy || !canEnterVaultSecrets()} />
      <div className="vault-actions"><Button type="submit" disabled={action.busy || !canEnterVaultSecrets()}>{action.busy ? "Follow your browser’s prompts…" : "Continue"}</Button><Button type="button" variant="ghost" disabled={action.busy} onClick={() => { form.current?.reset(); setOpen(false); }}>Cancel</Button></div>
    </form>}
    {action.error ? <p role="alert">{action.error}</p> : null}
  </section>;
}
