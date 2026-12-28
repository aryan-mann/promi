import { canEnterVaultSecrets, submitVaultInput } from "@promi/client";
import type { AppInteraction } from "@promi/protocol";
import { CircleCheck, LockKeyhole } from "lucide-react";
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
  const canEnter = canEnterVaultSecrets();
  const locked = connection && !status.isError && status.data?.state === "locked";
  const cancel = <Button type="button" variant="ghost" disabled={action.busy || cancelling} onClick={() => {
    form.current?.reset();
    setCancelling(true);
    setCancelError(false);
    void onRespond({ kind: "cancel", interactionId: interaction.id }).catch(() => setCancelError(true)).finally(() => setCancelling(false));
  }}>{cancelling ? "Cancelling…" : "Cancel"}</Button>;

  return <section className="vault-panel vault-inline" data-semantic-id="vault-private-input" aria-labelledby={`${id}-title`}>
    <header className="vault-inline-heading">
      <LockKeyhole aria-hidden="true" />
      <div>
        <h3 id={`${id}-title`}>{interaction.operation === "replace" ? "Replace" : "Save"} <code>{interaction.key}</code></h3>
        <p id={`${id}-privacy`}>Private to Vault. Never in chat.</p>
      </div>
    </header>
    {interaction.purpose && <p>{interaction.purpose}</p>}
    {!canEnter ? <p role="alert">Use HTTPS or this device’s local Promi address to enter a secret.</p> : null}
    {!connection || status.isPending ? <p role="status">Loading vault…</p>
      : status.isError ? <Button type="button" variant="outline" onClick={() => void status.refetch()}>Retry loading Vault</Button>
      : status.data?.state === "not-configured" ? <VaultSetup connection={connection} />
      : locked && status.data ? <VaultPasswordUnlock key={status.data.epoch} connection={connection} status={status.data} cancel={cancel} />
      : unlocked && keys.isPending ? <p role="status">Checking saved keys…</p> : null}
    {keys.isError && unlocked ? <Button type="button" variant="outline" onClick={() => void keys.refetch()}>Retry loading keys</Button> : null}
    {saved ? <p className="vault-inline-saved" role="status"><CircleCheck aria-hidden="true" />Saved to Credentials Vault.</p>
      : metadataReady && connection ? <form ref={form.ref} className="vault-form" autoComplete="off" onSubmit={(event) => {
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
      {entry?.usedBy.length ? <div className="vault-inline-warning">
        <p>Plugins need your approval again before they can use the new value. Replacing this key affects these uses:</p>
        <ul className="vault-used-by">{entry.usedBy.map((consumer) => <li key={consumer}>{consumer}</li>)}</ul>
      </div> : null}
      <Label htmlFor={id}>Secret value<span className="sr-only"> for {interaction.key}</span></Label>
      <Input ref={secret} id={id} type="password" required maxLength={32768} autoComplete="off"
        aria-describedby={`${id}-privacy`} disabled={action.busy || cancelling || !canEnter} />
      <div className="vault-inline-actions">
        {cancel}
        <Button type="submit" disabled={action.busy || cancelling || !canEnter}>
          {action.busy ? "Saving privately…" : interaction.operation === "replace" ? "Replace key" : "Save to vault"}
        </Button>
      </div>
    </form> : !locked && <div className="vault-inline-actions">{cancel}</div>}
    {action.error ? <p role="alert">{action.error}</p> : null}
    {cancelError ? <p role="alert">Could not cancel. Try again.</p> : null}
  </section>;
}
