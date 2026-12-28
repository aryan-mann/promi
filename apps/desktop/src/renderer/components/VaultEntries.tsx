import { Ellipsis, KeyRound, Plus } from "lucide-react";
import { canEnterVaultSecrets, createVaultKey, removeVaultKey, replaceVaultKey, updateVaultKeyMetadata, revokeVaultKeyUses } from "@promi/client";
import { HUGGING_FACE_KEY, vaultKeySchema, vaultReference, type CoreConnection, type VaultEntryMetadata } from "@promi/protocol";
import { useId, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { refreshVaultMetadata, useVaultMetadata } from "../vault-query.js";
import { Button } from "./ui/button.js";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "./ui/dropdown-menu.js";
import { Input } from "./ui/input.js";
import { Label } from "./ui/label.js";
import { VaultMetadataFields, readVaultMetadataFields } from "./VaultMetadataFields.js";
import { usePrivateForm, useVaultPrivateAction } from "./vault-private-action.js";

export function VaultEntries() {
  const { connection, status, keys } = useVaultMetadata();
  const list = keys.data;
  const [adding, setAdding] = useState(false);
  if (!connection || status.data?.state !== "unlocked") return null;
  return <section className="vault-entries" data-semantic-id="vault-entries">
    <header className="vault-list-heading"><h3>Saved keys {list && !keys.isError ? <span className="vault-count">{list.entries.length}</span> : null}</h3>
      {list && !keys.isError ? <Button size="sm" variant={list.entries.length ? "outline" : "default"} disabled={adding || !canEnterVaultSecrets()} onClick={() => setAdding(true)}><Plus aria-hidden="true" />Add key</Button> : null}
    </header>
    {keys.isPending ? <p className="vault-hint" role="status">Loading keys…</p> : keys.isError ? <div><p role="alert">Could not load saved keys.</p><Button size="sm" variant="outline" onClick={() => { void keys.refetch(); }}>Try again</Button></div> : list ? <>
      {adding ? <div className="vault-create-panel"><VaultCreateKey connection={connection} revision={list.revision} onClose={() => setAdding(false)} /></div> : null}
      {list.entries.length === 0 ? !adding && <div className="vault-empty"><KeyRound aria-hidden="true" /><div><strong>No keys saved yet</strong><p>Give a key a name so you can select it later without revealing its value.</p></div></div> : <ul className="vault-entry-list">{list.entries.map((entry) => <VaultEntry key={entry.id} connection={connection} entry={entry} revision={list.revision} />)}</ul>}
    </> : null}
  </section>;
}

interface CreateKeyProps {
  connection: CoreConnection;
  revision: number;
  preset?: "hugging-face";
  initialHints?: readonly string[];
  initialHosts?: readonly string[];
  onClose?(): void;
  setup?: { name?: string; saved(entry: VaultEntryMetadata): void };
}

export function VaultCreateKey({ connection, revision, preset, initialHints, initialHosts, onClose, setup }: CreateKeyProps) {
  const client = useQueryClient();
  const action = useVaultPrivateAction();
  const form = usePrivateForm();
  const [huggingFace, setHuggingFace] = useState(preset === "hugging-face");
  const key = useRef<HTMLInputElement>(null);
  const secret = useRef<HTMLInputElement>(null);
  const [validation, setValidation] = useState("");
  const id = useId();
  return <form ref={form.ref} className="vault-form vault-create" autoComplete="off" data-semantic-id="vault-create-key" onSubmit={(event) => {
    event.preventDefault();
    const parsed = vaultKeySchema.safeParse(key.current?.value ?? "");
    if (!parsed.success) {
      setValidation("Use letters, numbers, dashes or underscores, separated by dots. Each part must start with a letter or number.");
      if (secret.current) secret.current.value = "";
      return;
    }
    let metadata: ReturnType<typeof readVaultMetadataFields>;
    try { metadata = readVaultMetadataFields(event.currentTarget); } catch (error) {
      setValidation(error instanceof Error ? error.message : "Check the key details.");
      if (secret.current) secret.current.value = "";
      return;
    }
    setValidation("");
    void action.run(async (signal) => {
      const entry = await createVaultKey(connection, { key: parsed.data, value: secret.current?.value ?? "", ...metadata, expectedRevision: revision });
      void refreshVaultMetadata(client, connection);
      if (!signal.aborted) { if (setup) setup.saved(entry); else onClose?.(); }
    }, event.currentTarget);
  }}>
    {!setup && <h3>{huggingFace ? "Add a Hugging Face key" : "Add a key"}</h3>}
    {!setup && !preset && !initialHints && <div className="vault-actions" role="group" aria-label="Key preset">
      <Button size="sm" variant="outline" type="button" aria-pressed={!huggingFace} disabled={action.busy} onClick={() => setHuggingFace(false)}>Custom</Button>
      <Button size="sm" variant="outline" type="button" aria-pressed={huggingFace} disabled={action.busy} onClick={() => setHuggingFace(true)}>Hugging Face</Button>
    </div>}
    {huggingFace && <p className="vault-hint"><a href="https://huggingface.co/settings/tokens" target="_blank" rel="noreferrer">Create a fine-grained token</a> with read access to public gated repositories. No write permissions needed.</p>}
    <Label htmlFor={`${id}-key`}>Name</Label><Input key={String(huggingFace)} defaultValue={huggingFace ? HUGGING_FACE_KEY : setup?.name ?? ""} id={`${id}-key`} ref={key} placeholder="service.api_key" maxLength={160} required disabled={action.busy} autoComplete="off" spellCheck={false} />
    <Label htmlFor={`${id}-value`}>{huggingFace ? "Access token" : "Secret value"}</Label><Input key={huggingFace ? "hugging-face-value" : "custom-value"} id={`${id}-value`} ref={secret} type="password" required maxLength={32768} autoComplete="off" disabled={action.busy || !canEnterVaultSecrets()} />
    {setup ? <p className="vault-hint">Saved privately. Review access before the plugin can use this key.</p> : huggingFace ? <details><summary>Optional details</summary>
      <VaultMetadataFields hints={[HUGGING_FACE_KEY]} hosts={initialHosts} />
    </details> : <VaultMetadataFields hints={initialHints} hosts={initialHosts} />}
    <div className="vault-actions"><Button type="submit" disabled={action.busy || !canEnterVaultSecrets()}>{action.busy ? "Saving…" : "Save key"}</Button><Button type="button" variant="ghost" disabled={action.busy} onClick={() => { form.current?.reset(); setValidation(""); onClose?.(); }}>{onClose ? "Cancel" : "Clear"}</Button></div>
    {validation || action.error ? <p role="alert">{validation || action.error}</p> : null}
  </form>;
}

type VaultEntryPanel = "uses" | "edit" | "replace" | "delete";

function VaultEntry(props: { connection: CoreConnection; entry: VaultEntryMetadata; revision: number }) {
  const { entry } = props;
  const [panel, setPanel] = useState<VaultEntryPanel>();
  const [copyStatus, setCopyStatus] = useState("");
  const token = vaultReference(entry.key);
  const count = entry.usedBy.length;
  const close = () => setPanel(undefined);
  const showPanel = (next: VaultEntryPanel) => { setCopyStatus(""); setPanel(next); };
  const copy = () => {
    const fallback = () => setCopyStatus("Select the reference to copy it.");
    if (!navigator.clipboard) { fallback(); return; }
    void navigator.clipboard.writeText(token).then(() => setCopyStatus("Reference copied."), fallback);
  };
  return <li className="vault-entry" data-semantic-id="vault-entry">
    <div className="vault-entry-heading">
      <code className="vault-entry-reference" title={token}>{token}</code>
      <small>{entry.hosts.length ? entry.hosts.join(", ") : "No hosts"} · {count} approved {count === 1 ? "use" : "uses"}</small>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon-sm" className="vault-entry-menu-trigger" />}
          aria-label={`Actions for ${entry.key}`}><Ellipsis aria-hidden="true" /></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-40">
          <DropdownMenuItem onClick={copy}>Copy reference</DropdownMenuItem>
          <DropdownMenuItem onClick={() => showPanel("uses")}>Approved uses</DropdownMenuItem>
          <DropdownMenuItem onClick={() => showPanel("edit")}>Edit details</DropdownMenuItem>
          <DropdownMenuItem onClick={() => showPanel("replace")}>Replace value</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => showPanel("delete")}>Delete key…</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
    {copyStatus ? <p className="vault-copy-status" role="status">{copyStatus}</p> : null}
    {panel ? <VaultEntryDetails key={panel} {...props} mode={panel} onClose={close} /> : null}
  </li>;
}

function VaultEntryDetails({ connection, entry, revision, mode, onClose }: {
  connection: CoreConnection; entry: VaultEntryMetadata; revision: number; mode: VaultEntryPanel; onClose(): void;
}) {
  const client = useQueryClient();
  const action = useVaultPrivateAction();
  return <div className="vault-entry-details">
    {mode === "edit" ? <VaultEditMetadata key={`${entry.id}:${revision}`} connection={connection} entry={entry} revision={revision} onClose={onClose} /> : null}
    {mode === "uses" ? <div data-semantic-id="vault-approved-uses" className="vault-detail-group"><h4>Approved uses</h4>
      {entry.usedBy.length ? <ul className="vault-used-by">{entry.usedBy.map((use) => <li key={use}>{use}</li>)}</ul> : <p>No approved uses.</p>}
      <div className="vault-actions">
        {entry.usedBy.length ? <Button type="button" variant="outline" size="sm" disabled={action.busy} onClick={() => {
          void action.run(async () => { await revokeVaultKeyUses(connection, entry.id, revision); void refreshVaultMetadata(client, connection); });
        }}>Revoke all uses</Button> : null}
        <Button type="button" variant="ghost" size="sm" disabled={action.busy} onClick={onClose}>Close</Button>
      </div>
    </div> : null}
    {mode === "replace" || mode === "delete" ? <div className="vault-edit">
      <p>{entry.usedBy.length ? `${mode === "delete" ? "Deleting this key will break" : "Replacing this value will affect"} these uses:` : "No uses are currently recorded for this key."}</p>
      {entry.usedBy.length ? <ul className="vault-used-by">{entry.usedBy.map((consumer) => <li key={consumer}>{consumer}</li>)}</ul> : null}
      {mode === "replace" && entry.usedBy.length > 0 ? <p>Plugins need your approval again before they can use the new value.</p> : null}
      {mode === "replace" ? <VaultReplaceValue key={entry.id} connection={connection} entryId={entry.id} revision={revision} onClose={onClose} /> : <div className="vault-actions"><Button type="button" variant="destructive" disabled={action.busy} onClick={() => {
        void action.run(async (signal) => {
          await removeVaultKey(connection, entry.id, revision);
          if (!signal.aborted) onClose();
          void refreshVaultMetadata(client, connection);
        });
      }}>{action.busy ? "Deleting…" : "Delete key permanently"}</Button><Button type="button" variant="ghost" disabled={action.busy} onClick={onClose}>Cancel</Button></div>}
    </div> : null}
    {action.error ? <p role="alert">{action.error}</p> : null}
  </div>;
}

function VaultEditMetadata({ connection, entry, revision, onClose }: { connection: CoreConnection; entry: VaultEntryMetadata; revision: number; onClose(): void }) {
  const client = useQueryClient();
  const action = useVaultPrivateAction();
  const [validation, setValidation] = useState("");
  return <div data-semantic-id="vault-key-metadata">
    <small>Updated {new Date(entry.updatedAt).toLocaleString()}</small>
    <form className="vault-form" onSubmit={(event) => {
      event.preventDefault();
      let metadata: ReturnType<typeof readVaultMetadataFields>;
      try { metadata = readVaultMetadataFields(event.currentTarget); } catch (error) {
        setValidation(error instanceof Error ? error.message : "Check the key details.");
        return;
      }
      setValidation("");
      void action.run(async (signal) => {
        await updateVaultKeyMetadata(connection, entry.id, { ...metadata, expectedRevision: revision });
        if (!signal.aborted) onClose();
        void refreshVaultMetadata(client, connection);
      });
    }}>
      <VaultMetadataFields description={entry.description} hints={entry.hints} hosts={entry.hosts} />
      <div className="vault-actions"><Button type="submit" disabled={action.busy}>Save details</Button><Button type="button" variant="ghost" disabled={action.busy} onClick={onClose}>Cancel</Button></div>
    </form>
    {validation || action.error ? <p role="alert">{validation || action.error}</p> : null}
  </div>;
}

function VaultReplaceValue({ connection, entryId, revision, onClose }: { connection: CoreConnection; entryId: string; revision: number; onClose(): void }) {
  const client = useQueryClient();
  const action = useVaultPrivateAction();
  const form = usePrivateForm();
  const secret = useRef<HTMLInputElement>(null);
  const id = useId();
  return <form ref={form.ref} className="vault-form" autoComplete="off" onSubmit={(event) => {
    event.preventDefault();
    void action.run(async (signal) => {
      await replaceVaultKey(connection, entryId, { value: secret.current?.value ?? "", expectedRevision: revision });
      void refreshVaultMetadata(client, connection);
      if (!signal.aborted) onClose();
    }, event.currentTarget);
  }}>
    <Label htmlFor={id}>New secret value</Label><Input id={id} ref={secret} type="password" required maxLength={32768} autoComplete="off" disabled={action.busy || !canEnterVaultSecrets()} />
    <div className="vault-actions"><Button type="submit" disabled={action.busy || !canEnterVaultSecrets()}>{action.busy ? "Saving…" : "Replace value"}</Button><Button type="button" variant="ghost" disabled={action.busy} onClick={() => { form.current?.reset(); onClose(); }}>Cancel</Button></div>
    {action.error ? <p role="alert">{action.error}</p> : null}
  </form>;
}
