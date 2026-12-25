import { hasMacKeychain, MacVault } from "./MacVault.js";
import { canEnterVaultSecrets, unlockVault } from "@promi/client";
import type { CoreConnection, VaultStatus } from "@promi/protocol";
import { useQueryClient } from "@tanstack/react-query";
import { useId, useRef } from "react";
import { refreshVaultMetadata } from "../vault-query.js";
import { unlockVaultHardware, vaultHardwareAvailable } from "../vault-hardware.js";
import { Button } from "./ui/button.js";
import { Input } from "./ui/input.js";
import { Label } from "./ui/label.js";
import { usePrivateForm, useVaultPrivateAction } from "./vault-private-action.js";

export function VaultPasswordUnlock({ connection, status }: { connection: CoreConnection; status: VaultStatus }) {
  const client = useQueryClient();
  const action = useVaultPrivateAction();
  const form = usePrivateForm();
  const password = useRef<HTMLInputElement>(null);
  const id = useId();
  const regular = <form ref={form.ref} className="vault-form" autoComplete="off" data-semantic-id="vault-unlock" onSubmit={(event) => {
    event.preventDefault();
    const node = event.currentTarget;
    void action.run(async () => {
      await unlockVault(connection, password.current?.value ?? "", status.epoch);
      void refreshVaultMetadata(client, connection);
    }, node);
  }}>
    <Label htmlFor={id}>Recovery password or code</Label>
    <Input ref={password} id={id} type="password" required maxLength={1024} autoComplete="off" disabled={action.busy || !canEnterVaultSecrets()} />
    <div className="vault-actions">
      <Button type="submit" disabled={action.busy || !canEnterVaultSecrets()}>{action.busy ? "Unlocking…" : "Unlock vault"}</Button>
      {status.hardwareEnrolled && vaultHardwareAvailable() ? <Button type="button" variant="outline" disabled={action.busy} onClick={() => {
        void action.run(async (signal) => {
          await unlockVaultHardware(connection, signal);
          void refreshVaultMetadata(client, connection);
        }, form.current ?? undefined);
      }}>Use passkey or security key</Button> : null}
    </div>
    {action.error ? <p role="alert">{action.error}</p> : null}
  </form>;
  return hasMacKeychain() ? <MacVault connection={connection} status={status}>{regular}</MacVault> : regular;
}
