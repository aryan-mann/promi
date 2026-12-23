import { type CredentialSelectionDetails, type VaultKeySelection, parseVaultReference } from "@promi/protocol";
import { useState } from "react";
import { useVaultMetadata } from "../vault-query.js";
import { VaultCreateKey } from "./VaultEntries.js";
import { VaultPasswordUnlock } from "./VaultPasswordUnlock.js";
import { VaultReferenceInput } from "./VaultReferenceInput.js";
import { VaultSetup } from "./VaultSetup.js";
import { Button } from "./ui/button.js";
import "../vault.css";

export interface CredentialSelectionProps {
  details: CredentialSelectionDetails;
  onSelect(selection: VaultKeySelection): void;
  onCancel(): void;
  disabled?: boolean;
}

export function CredentialSelection(props: CredentialSelectionProps) {
  const [cancelled, setCancelled] = useState(false);
  return <section className="vault-panel" data-semantic-id="credential-selection">
    <h3>{props.details.title}</h3>
    <p>Allow <strong>{props.details.pluginId}</strong> to use a saved key for <strong>{props.details.field}</strong>?</p>
    <p>Destination: <code>{props.details.destination}</code></p>
    {props.details.purpose ? <p>{props.details.purpose}</p> : null}
    <p className="vault-hint">Approves only this field and destination. The key stays in your vault.</p>
    {!cancelled ? <SelectionForm {...props} /> : null}
    <Button type="button" variant="ghost" disabled={props.disabled || cancelled} onClick={() => { setCancelled(true); props.onCancel(); }}>Cancel</Button>
  </section>;
}

function SelectionForm({ details, onSelect, disabled = false }: CredentialSelectionProps) {
  const { connection, status, keys } = useVaultMetadata();
  const [selection, setSelection] = useState<VaultKeySelection>();
  const [adding, setAdding] = useState(false);
  const list = keys.data;
  // A changed list invalidates a prior choice rather than silently approving its new identity.
  const current = status.data?.state === "unlocked" && list && selection?.revision === list.revision
    && list.entries.some((entry) => entry.id === selection.entryId && entry.key === parseVaultReference(selection.reference));
  if (!connection || status.isPending) return <p>Loading vault…</p>;
  if (status.isError) return <div><p role="alert">Could not load the vault.</p><Button variant="outline" onClick={() => { void status.refetch(); }}>Try again</Button></div>;
  return <fieldset disabled={disabled}>
    {status.data?.state === "not-configured" ? <VaultSetup connection={connection} />
      : status.data?.state === "locked" ? <VaultPasswordUnlock key={status.data.epoch} connection={connection} status={status.data} />
      : status.data?.state === "unlocked" ? <>
        <VaultReferenceInput value={selection?.reference ?? details.reference ?? ""} keyHints={details.keyHints} label="Choose a key" disabled={disabled} onChange={(_value, proof) => setSelection(proof)} />
        {keys.isError ? <p role="alert">Could not load saved keys. Try again in Credentials Vault settings.</p> : null}
        <Button type="button" disabled={disabled || !current} onClick={() => { if (current && selection) onSelect(selection); }}>Allow this key for this destination</Button>
        <Button type="button" variant="outline" disabled={disabled} onClick={() => setAdding(!adding)}>{adding ? "Close new key form" : "Add a private key"}</Button>
        {adding && list ? <VaultCreateKey key={`${status.data.epoch}:${list.revision}`} connection={connection} revision={list.revision} initialHints={details.keyHints.filter(hint => hint !== "*").slice(0, 100)} /> : null}
        <p className="vault-hint">A new key does nothing until you choose it above.</p>
      </> : null}
  </fieldset>;
}
