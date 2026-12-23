import { canEnterVaultSecrets, submitVaultInput } from "@promi/client";
import { vaultReference, type AppInteraction } from "@promi/protocol";
import { useId, useRef, useState } from "react";
import { refreshVaultMetadata, useVaultMetadata } from "../vault-query.js";
import { VaultPasswordUnlock } from "./VaultPasswordUnlock.js";
import { VaultSetup } from "./VaultSetup.js";
import { usePrivateForm, useVaultPrivateAction } from "./vault-private-action.js";
import { Button } from "./ui/button.js";
import { Input } from "./ui/input.js";
import { Label } from "./ui/label.js";
import "../vault.css";

export type VaultInputInteraction = Extract<AppInteraction, { kind: "vault_input" }>;

export interface VaultPrivateInputProps {
  interaction: VaultInputInteraction;
  onRespond(response: { kind: "cancel"; interactionId: string }): Promise<void>;
}

export function VaultPrivateInput(props: VaultPrivateInputProps) {
  // A different interaction never inherits a previous private input buffer.
  return <PrivateInputCard key={props.interaction.id} {...props} />;
}

function PrivateInputCard({ interaction, onRespond }: VaultPrivateInputProps) {
  const { connection, status, keys, client } = useVaultMetadata();
  const action = useVaultPrivateAction();
  const form = usePrivateForm();
  const secret = useRef<HTMLInputElement>(null);
  const [saved, setSaved] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState(false);
  const id = useId();
  const entry = keys.data?.entries.find((item) => item.key === interaction.key);
  const unlocked = status.data?.state === "unlocked";
  const metadataReady = unlocked && keys.isSuccess && keys.data !== undefined;
  return <section className="vault-panel vault-private-input" data-semantic-id="vault-private-input">
    <h3>{interaction.title}</h3>
    {interaction.purpose ? <p>{interaction.purpose}</p> : null}
    <code className="vault-reference">{vaultReference(interaction.key)}</code>
    <p className="vault-hint">Goes straight to your encrypted vault, never into a chat.</p>
    {!canEnterVaultSecrets() ? <p role="alert">Use HTTPS or this device’s local Promi address to enter a secret.</p> : null}
    {!connection || status.isPending ? <p>Loading vault…</p> : status.isError ? <p role="alert">Could not load the vault. Try again in Credentials Vault settings.</p> : status.data?.state === "not-configured" ? <VaultSetup connection={connection} /> : status.data?.state === "locked" ? <VaultPasswordUnlock key={status.data.epoch} connection={connection} status={status.data} /> : null}
    {keys.isError && unlocked ? <p role="alert">Could not check saved keys. Try again in Credentials Vault settings.</p> : null}
    {metadataReady && connection && !saved ? <form ref={form.ref} className="vault-form" autoComplete="off" onSubmit={(event) => {
      event.preventDefault();
      const revision = keys.data?.revision;
      if (revision === undefined || !unlocked) { event.currentTarget.reset(); return; }
      void action.run(async (signal) => {
        // Deliberately not useMutation/onRespond: private HTTP is the only value-bearing path.
        await submitVaultInput(connection, interaction.id, { value: secret.current?.value ?? "", expectedRevision: revision });
        if (!signal.aborted) setSaved(true);
        void refreshVaultMetadata(client, connection);
      }, event.currentTarget);
    }}>
      {entry?.usedBy.length ? <div><p>Replacing this key affects these uses:</p><ul className="vault-used-by">{entry.usedBy.map((consumer) => <li key={consumer}>{consumer}</li>)}</ul></div> : null}
      <Label htmlFor={id}>Secret value for {interaction.key}</Label>
      <Input ref={secret} id={id} type="password" required maxLength={32768} autoComplete="off" disabled={action.busy || cancelling || !canEnterVaultSecrets()} />
      <div className="vault-actions"><Button type="submit" disabled={action.busy || cancelling || !canEnterVaultSecrets()}>{action.busy ? "Saving privately…" : "Save to vault"}</Button></div>
    </form> : null}
    {saved ? <p role="status">Saved to Credentials Vault.</p> : <Button type="button" variant="ghost" disabled={action.busy || cancelling} onClick={() => {
      form.current?.reset();
      setCancelling(true);
      setCancelError(false);
      void onRespond({ kind: "cancel", interactionId: interaction.id }).catch(() => setCancelError(true)).finally(() => setCancelling(false));
    }}>{cancelling ? "Cancelling…" : "Cancel"}</Button>}
    {action.error ? <p role="alert">{action.error}</p> : null}
    {cancelError ? <p role="alert">Could not cancel. Try again.</p> : null}
  </section>;
}
