import type { PrivateCredentialSelectionUpdate, PrivateCredentialSlotState } from "@promi/protocol";

import { Button } from "./ui/button.js";
import { VaultReferenceInput } from "./VaultReferenceInput.js";
import { SettingsInfo } from "./SettingsSection.js";

const statusText: Record<PrivateCredentialSlotState["status"], string> = {
  unselected: "No Vault key selected. Existing authentication remains unchanged.",
  ready: "Vault key approved for the destinations below.",
  locked: "The Vault is locked. Unlock it before use; existing credentials are not used as a fallback.",
  "approval-required": "The key or approval changed. Select the current key again to approve this use.",
  "not-configured": "Set up Credentials Vault before choosing a key.",
  unsupported: "This credential transport does not support Vault yet.",
  unavailable: "This credential source is unavailable. Refresh and review its configuration.",
};

/** Only references, UUID/revision proofs and displayed destination metadata enter React state. */
export function PrivateCredentialSlotField({ state, disabled = false, onChange }: {
  state: PrivateCredentialSlotState;
  disabled?: boolean;
  onChange(update: PrivateCredentialSelectionUpdate): void;
}) {
  const unavailable = disabled || state.configRevision === null || state.status === "unsupported" || state.targets.length === 0;
  return <section className="vault-form" data-semantic-id="private-credential-slot" aria-label={state.title}>
    {state.requiresRecovery ? <p className="vault-hint" role="status">This connection change is held. Choosing a key below explicitly recovers and reapproves the displayed use; it never silently restores previous credentials.</p> : null}
    <div className="vault-destination" data-semantic-id="private-credential-destination">
      <span className="vault-destination-label">Sends to</span>
      {state.targets.map(target => <div key={target.consumer} className="vault-destination-target">
        <span className="vault-destination-method">{target.methods.join(" / ")}</span>
        <code title={target.endpoint}>{target.endpoint}</code>
        <SettingsInfo title="How the key is sent">
          <p>Sent privately as <code>{target.header}</code>{target.prefix ? <> with prefix <code>{target.prefix}</code></> : null}. The key stays hidden.</p>
          <p>Used by {state.source}. {statusText[state.status]}</p>
          <p>Choosing a key approves only this use. Existing credentials are kept, not migrated.</p>
        </SettingsInfo>
      </div>)}
    </div>
    <VaultReferenceInput value={state.reference ?? ""} disabled={unavailable} allowEmpty={false} keyHints={state.keyHints} label={state.requiresRecovery ? `Recover ${state.title} with a key` : "Key"}
      onChange={(_reference, selection) => {
        if (!selection || state.configRevision === null || unavailable) return;
        onChange({ action: "select", expectedConfigRevision: state.configRevision, context: state.context,
          ...(state.requiresRecovery ? { recoverBlocked: true } : {}),
          selection, targets: state.targets.map(({ consumer, endpoint }) => ({ consumer, endpoint })) });
      }} />
    {state.reference || state.requiresRecovery ? <Button type="button" size="sm" variant="outline" disabled={disabled || state.configRevision === null} onClick={() => {
      if (state.configRevision !== null) onChange({ action: "legacy", context: state.context, expectedConfigRevision: state.configRevision,
        ...(state.requiresRecovery ? { recoverBlocked: true } : {}) });
    }}>{state.requiresRecovery ? "Recover using previous credentials" : state.slot.startsWith("voice:") ? "Remove key selection" : "Use previous credentials"}</Button> : null}
  </section>;
}
