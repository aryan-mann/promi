import { hasMacKeychain, MacVault } from "./MacVault.js";
import { canEnterVaultSecrets, setupVault } from "@promi/client";
import type { CoreConnection } from "@promi/protocol";
import { useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { refreshVaultMetadata } from "../vault-query.js";
import { usePrivateForm, useVaultPrivateAction } from "./vault-private-action.js";
import { Button } from "./ui/button.js";
import { Input } from "./ui/input.js";
import { Label } from "./ui/label.js";

export function VaultSetup({ connection }: { connection: CoreConnection }) {
  const client = useQueryClient();
  const action = useVaultPrivateAction();
  const form = usePrivateForm();
  const password = useRef<HTMLInputElement>(null);
  const confirmation = useRef<HTMLInputElement>(null);
  const [validation, setValidation] = useState("");
  const id = useId();
  const regular = <form ref={form.ref} className="vault-form" autoComplete="off" data-semantic-id="vault-setup" onSubmit={(event) => {
    event.preventDefault();
    if ((password.current?.value.length ?? 0) < 12 || password.current?.value !== confirmation.current?.value) {
      setValidation("Use at least 12 characters and make both passwords match.");
      event.currentTarget.reset();
      return;
    }
    setValidation("");
    void action.run(async () => {
      await setupVault(connection, password.current?.value ?? "");
      void refreshVaultMetadata(client, connection);
    }, event.currentTarget);
  }}>
    <h3>Set up your vault</h3>
    <p>At least 12 characters, separate from your Promi sign-in.</p>
    <Label htmlFor={`${id}-password`}>Recovery password</Label>
    <Input id={`${id}-password`} ref={password} type="password" required minLength={12} maxLength={1024} autoComplete="off" disabled={action.busy || !canEnterVaultSecrets()} />
    <Label htmlFor={`${id}-confirm`}>Confirm recovery password</Label>
    <Input id={`${id}-confirm`} ref={confirmation} type="password" required minLength={12} maxLength={1024} autoComplete="off" disabled={action.busy || !canEnterVaultSecrets()} />
    <div className="vault-actions"><Button type="submit" disabled={action.busy || !canEnterVaultSecrets()}>{action.busy ? "Setting up…" : "Create vault"}</Button><Button type="button" variant="ghost" disabled={action.busy} onClick={() => { form.current?.reset(); setValidation(""); }}>Clear</Button></div>
    {validation || action.error ? <p role="alert">{validation || action.error}</p> : null}
  </form>;
  return hasMacKeychain() ? <MacVault connection={connection}>{regular}</MacVault> : regular;
}
