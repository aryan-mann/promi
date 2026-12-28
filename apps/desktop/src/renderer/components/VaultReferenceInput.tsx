import { matchesVaultKeyHints, parseVaultReference, vaultKeyHostAllowed, vaultReference, type VaultKeySelection } from "@promi/protocol";
import { updateVaultKeyMetadata } from "@promi/client";
import { useId, useState } from "react";
import { refreshVaultMetadata, useVaultMetadata } from "../vault-query.js";
import { useVaultPrivateAction } from "./vault-private-action.js";
import { Button } from "./ui/button.js";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "./ui/command.js";
import { Label } from "./ui/label.js";
import { Check, List, ListFilter, X } from "lucide-react";
import { SettingsIconButton, SettingsInfo } from "./SettingsSection.js";
import "../vault.css";

export interface VaultReferenceInputProps {
  value: string;
  onChange(value: string, selection?: VaultKeySelection): void;
  label?: string;
  disabled?: boolean;
  keyHints?: readonly string[];
  /** Some consumers require a separately labelled, explicit return to legacy mode. */
  allowEmpty?: boolean;
  /** Hosts the consumer needs this key for; the chosen key must allow each one. */
  requiredHosts?: readonly string[];
  /** The surrounding row already shows the label; keep it for screen readers only. */
  hideLabel?: boolean;
  autoFocus?: boolean;
}

/** A complete credential reference only, never interpolation in arbitrary text. */
export function VaultReferenceInput(props: VaultReferenceInputProps) {
  return <ReferenceEditor key={`${props.value}\u0000${Boolean(props.disabled)}`} {...props} />;
}

function ReferenceEditor({ value, onChange, label = "Vault reference", disabled = false, keyHints, allowEmpty = true, requiredHosts = [], hideLabel = false, autoFocus = false }: VaultReferenceInputProps) {
  const { status, keys, connection, client } = useVaultMetadata();
  const allow = useVaultPrivateAction();
  const [focused, setFocused] = useState(false);
  const [showAll, setShowAll] = useState(false);
  // Search text is not a saved credential reference. Never autosave partial input on each key.
  const [draft, setDraft] = useState(value);
  // Both save gestures intentionally send an unchanged reference too: reselection authorizes it again.
  const commit = (next: string) => {
    if (next === "") { if (allowEmpty) onChange(next); return; }
    const list = keys.data;
    const entry = list?.entries.find((entry) => entry.key === parseVaultReference(next));
    if (status.data?.state === "unlocked" && list && entry) {
      onChange(next, { reference: next, entryId: entry.id, revision: list.revision });
    }
  };
  const id = useId();
  const key = parseVaultReference(draft);
  const unlocked = status.data?.state === "unlocked";
  const entries = unlocked ? keys.data?.entries ?? [] : [];
  const narrowed = keyHints !== undefined && !keyHints.includes("*");
  const suggestions = !narrowed || showAll ? entries : entries.filter((entry) => matchesVaultKeyHints(entry, keyHints));
  const missing = unlocked && keys.isSuccess && key !== undefined && !entries.some((entry) => entry.key === key);
  const partial = draft.startsWith("{{") && !draft.endsWith("}}");
  const invalid = draft.length > 0 && !partial && key === undefined;
  // Problems are shown; the how-to lives behind the (i) so the default state is one clean field.
  const problem = status.isError || keys.isError ? "Couldn't check your saved keys."
    : status.data?.state === "not-configured" ? "Set up the Vault (Settings → Vault) to add a key."
    : status.data?.state === "locked" ? "Unlock the Vault (Settings → Vault) to choose a key."
    : missing ? "That key isn't in your vault."
    : invalid ? "Use one complete reference, like {{service.api_key}}."
    : undefined;
  // The saved key must allow every host the consumer needs; offer to add the missing ones.
  const saved = entries.find((entry) => entry.key === parseVaultReference(value));
  const missingHosts = saved ? requiredHosts.filter((host) => !vaultKeyHostAllowed(saved.hosts, host)) : [];
  const allowHosts = () => {
    const list = keys.data;
    if (!saved || !list || !connection) return;
    void allow.run(async () => {
      await updateVaultKeyMetadata(connection, saved.id, { description: saved.description, hints: [...saved.hints], hosts: [...saved.hosts, ...missingHosts], expectedRevision: list.revision });
      void refreshVaultMetadata(client, connection);
    });
  };
  // Re-choosing the same key is a deliberate re-approval, so Enter commits even when unchanged.
  const committable = !disabled && unlocked && keys.isSuccess && draft !== "" && key !== undefined && !missing;
  const canCommit = committable && draft !== value;
  return <div className="vault-reference-input" data-semantic-id="vault-reference-input">
    <div className={hideLabel ? "sr-only" : "vault-reference-label"}>
      <Label htmlFor={id}>{label}</Label>
      {hideLabel ? null : <SettingsInfo title={label}>Pick a saved key, or type its full reference like <code>{"{{service.api_key}}"}</code> and press Enter. Only the reference is stored here, never the secret.</SettingsInfo>}
    </div>
    <div className="vault-reference-field">
      <Command className="vault-reference-command" onFocus={() => setFocused(true)} onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setFocused(false);
        }
      }} onKeyDown={(event) => { if (event.key === "Enter" && committable && !partial) { commit(draft); setFocused(false); } }}>
        <CommandInput id={id} autoFocus={autoFocus} value={draft} onValueChange={(next) => { setDraft(next); setFocused(true); }} maxLength={164} disabled={disabled || !unlocked}
          placeholder={unlocked ? "Search your keys" : "Vault unavailable"} autoComplete="off" spellCheck={false} aria-describedby={`${id}-hint`} aria-invalid={invalid || missing} />
        {focused && unlocked && !disabled ? <CommandList aria-label="Saved vault keys" className="vault-reference-list">
          <CommandEmpty>{keys.isPending ? "Loading saved keys…" : "No matching saved keys."}</CommandEmpty>
          {suggestions.map((entry) => <CommandItem key={entry.id} value={vaultReference(entry.key)} keywords={entry.hints} onSelect={() => { const reference = vaultReference(entry.key); setDraft(reference); commit(reference); setFocused(false); }}>
            <span><code>{vaultReference(entry.key)}</code>{entry.description ? <small className="block vault-hint">{entry.description}</small> : null}</span>
          </CommandItem>)}
        </CommandList> : null}
      </Command>
      {narrowed && unlocked ? <SettingsIconButton label={showAll ? "Show suggested keys only" : "Show all keys"} icon={showAll ? ListFilter : List}
        disabled={disabled} onClick={() => { setShowAll(!showAll); setFocused(true); }} /> : null}
      {canCommit ? <SettingsIconButton label="Use this key" icon={Check} tone="primary" onClick={() => { commit(draft); setFocused(false); }} /> : null}
      {allowEmpty && value !== "" && !disabled ? <SettingsIconButton label="Clear reference" icon={X} onClick={() => { setDraft(""); commit(""); }} /> : null}
    </div>
    {problem ? <p id={`${id}-hint`} className="vault-reference-problem" role="status">{problem}</p> : <span id={`${id}-hint`} hidden />}
    {!problem && missingHosts.length ? <div className="vault-reference-hosts" role="status" data-semantic-id="vault-reference-missing-hosts">
      <p className="vault-reference-problem">This key isn't allowed on {missingHosts.join(", ")} yet.
        {missingHosts.some((host) => host.startsWith("*.")) ? " *. means every subdomain." : ""} Allowing it applies to the key, not just this plugin.</p>
      <Button type="button" size="sm" variant="outline" disabled={disabled || allow.busy} onClick={allowHosts}>{allow.busy ? "Saving…" : `Allow on ${missingHosts.join(", ")}`}</Button>
      {allow.error ? <p role="alert">{allow.error}</p> : null}
    </div> : null}
  </div>;
}
