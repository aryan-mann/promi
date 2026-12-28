import { LockKeyhole } from "lucide-react";
import { type CoreConnection, type CredentialSelectionDetails, type VaultKeyList, type VaultKeySelection, type VaultHostApproval,
  parseVaultReference, vaultKeyHostAllowed, vaultReference } from "@promi/protocol";
import { useState } from "react";
import { useVaultMetadata } from "../vault-query.js";
import { CardFaces } from "./CardFaces.js";
import { VaultCreateKey } from "./VaultEntries.js";
import { VaultPasswordUnlock } from "./VaultPasswordUnlock.js";
import { VaultReferenceInput } from "./VaultReferenceInput.js";
import { VaultSetup } from "./VaultSetup.js";
import { Button } from "./ui/button.js";
import "../vault.css";

export interface CredentialSelectionProps {
  details: CredentialSelectionDetails;
  onSelect(selection: VaultKeySelection, hostApproval?: VaultHostApproval): void;
  onCancel(): void;
  disabled?: boolean;
}

export function CredentialSelection(props: CredentialSelectionProps) {
  const { details, disabled, onCancel } = props;
  const { connection, status, keys } = useVaultMetadata();
  const access = details.access;
  const session = status.data;
  const ready = connection && session?.state === "unlocked" && !status.isError && keys.isSuccess;
  const cancel = <Button type="button" variant="ghost" disabled={disabled} onClick={onCancel}>Cancel</Button>;
  const locked = connection && session?.state === "locked" && !status.isError;
  return <section className="vault-panel vault-inline" data-semantic-id="credential-selection">
    {ready ? <SelectionForm key={session.epoch} {...props} connection={connection} list={keys.data}
      onSelect={selection => {
        if (!access) props.onSelect(selection);
        else if (session.vaultId) props.onSelect(selection, { hosts: access.hosts, vaultId: session.vaultId, epoch: session.epoch });
      }} /> : <>
      <AccessHeading details={details} locked={locked} />
      {!connection || status.isPending ? <p role="status">Loading Vault…</p>
        : status.isError ? <Button variant="outline" onClick={() => void status.refetch()}>Retry loading Vault</Button>
        : status.data.state === "not-configured" ? <VaultSetup connection={connection} />
        : locked ? <VaultPasswordUnlock key={session.epoch} connection={connection} status={session} cancel={cancel} />
        : keys.isError ? <Button variant="outline" onClick={() => void keys.refetch()}>Retry loading keys</Button> : <p role="status">Loading keys…</p>}
      {!locked && <div className="vault-inline-actions">{cancel}</div>}
    </>}
  </section>;
}

function AccessHeading({ details, keyName, changeKey, locked }: {
  details: CredentialSelectionDetails; keyName?: string; changeKey?: () => void; locked?: boolean;
}) {
  const { pluginId, access } = details;
  const plugin = pluginId.replace(/^[a-z]/u, letter => letter.toUpperCase());
  const hosts = access?.hosts.join(", ") ?? details.destination;
  return <>
    <header className="vault-inline-heading">
      <LockKeyhole aria-hidden="true" />
      <h3>{locked ? <>Unlock Vault for <bdi>{plugin}</bdi></> : keyName ? <>Let <bdi>{plugin}</bdi> use {changeKey
        ? <Button type="button" unstyled className="vault-pick-key" aria-label={`Choose another key instead of ${keyName}`} onClick={changeKey}><code>{keyName}</code></Button>
        : <code>{keyName}</code>} on <bdi dir="ltr">{hosts}</bdi>?</>
        : <>Connect <bdi>{plugin}</bdi> to <bdi dir="ltr">{hosts}</bdi></>}</h3>
    </header>
    {!locked && details.purpose && <p>{details.purpose}</p>}
    {!locked && access?.hosts.some(host => host.startsWith("*.")) && <p className="vault-inline-warning">*. includes every subdomain.</p>}
    {!locked && access && "query" in access.auth && <p className="vault-inline-warning">The key will be sent in the URL.</p>}
  </>;
}

function AccessDetails({ details }: { details: CredentialSelectionDetails }) {
  const auth = details.access?.auth;
  return <>
    <p><bdi>{details.pluginId}</bdi> · <bdi>{details.title}</bdi> ({details.field})</p>
    <p><code dir="ltr">{details.destination}</code></p>
    {auth && <p>{"query" in auth ? `URL parameter: ${auth.query}` : `Header: ${auth.header}`}</p>}
  </>;
}

function SelectionForm({ details, onSelect, onCancel, disabled, connection, list }: CredentialSelectionProps & { connection: CoreConnection; list: VaultKeyList }) {
  const hints = details.keyHints.filter(hint => hint !== "*");
  const suggested = details.reference ? parseVaultReference(details.reference) : hints.length === 1 ? hints[0] : undefined;
  // Pin the displayed identity once. A later list refresh must not silently select a new UUID.
  const [selection, setSelection] = useState<VaultKeySelection | undefined>(() => {
    const entry = list.entries.find(item => item.key === suggested);
    return entry && { reference: vaultReference(entry.key), entryId: entry.id, revision: list.revision };
  });
  const [switching, setSwitching] = useState(false);
  const [adding, setAdding] = useState(list.entries.length === 0);
  const selected = selection?.revision === list.revision && list.entries.find(item => item.id === selection.entryId && item.key === parseVaultReference(selection.reference));
  const missing = selected ? details.access?.hosts.filter(host => !vaultKeyHostAllowed(selected.hosts, host)) ?? [] : [];
  if (adding) return <><AccessHeading details={details} /><VaultCreateKey connection={connection} revision={list.revision}
    setup={{ name: list.entries.some(item => item.key === suggested) ? undefined : suggested,
      saved: entry => {
        setSelection({ reference: vaultReference(entry.key), entryId: entry.id, revision: list.revision + 1 });
        setAdding(false);
      } }} onClose={() => list.entries.length ? setAdding(false) : onCancel()} /></>;
  const cancel = <Button type="button" variant="ghost" disabled={disabled} onClick={onCancel}>Cancel</Button>;
  if (!selected || !selection) return <>
    <AccessHeading details={details} />
    {selection && selection.revision > list.revision ? <p role="status">Checking the saved key…</p> : <>
      {selection && <p role="status">Saved keys changed. Choose the key again.</p>}
      <VaultReferenceInput value="" allowEmpty={false} keyHints={switching ? undefined : details.keyHints} autoFocus={switching} label="Choose a saved key" disabled={disabled}
        onChange={(_, proof) => setSelection(proof)} />
      <div className="vault-actions"><Button type="button" variant="outline" disabled={disabled} onClick={() => setAdding(true)}>Add a private key</Button></div>
    </>}
    <div className="vault-inline-actions">{cancel}</div>
  </>;
  return <CardFaces key={selected.id} label="key access" details={<AccessDetails details={details} />}>
    <AccessHeading details={details} keyName={selected.key}
      changeKey={!disabled && list.entries.length > 1 ? () => { setSwitching(true); setSelection(undefined); } : undefined} />
    {missing.length > 0 && <div className="vault-inline-warning" data-semantic-id="key-host-change">
      <p>Other approved plugins could use this key on <strong dir="ltr">{missing.join(", ")}</strong> too.</p>
    </div>}
    <div className="vault-inline-actions">
      {cancel}
      <Button type="button" disabled={disabled} onClick={() => onSelect(selection)}>
        {missing.length ? missing.length === 1 ? "Add host & allow" : "Add hosts & allow" : "Allow"}
      </Button>
    </div>
  </CardFaces>;
}
