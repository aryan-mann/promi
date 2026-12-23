import { fetchPrivateCredentialSlots, updatePrivateCredentialSlot } from "@promi/client";
import type { CoreConnection, PrivateCredentialSelectionUpdate, PrivateCredentialSlotState } from "@promi/protocol";
import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { coreStateKey, useCoreConnection } from "../app-state-query.js";
import { refreshVaultMetadata, vaultMetadataPrefix } from "../vault-query.js";
import { PrivateCredentialSlotField } from "./PrivateCredentialSlotField.js";
import { SettingsDisclosure } from "./SettingsSection.js";

export function PrivateCredentialSlotsPanel() {
  const connection = useCoreConnection();
  const slots = useQuery({
    queryKey: connection ? [...vaultMetadataPrefix(connection), "consumers"] : ["private-credentials", "pending"],
    queryFn: connection ? ({ signal }) => fetchPrivateCredentialSlots(connection, signal) : skipToken,
    retry: false, gcTime: 0,
  });
  const states = slots.data;
  return <>
    {slots.isPending ? <div className="settings-row"><p>Loading…</p></div> : slots.isError ? <div className="settings-row"><p role="alert">Could not check where keys can be used.</p></div>
      : connection ? states?.map(state => <SettingsDisclosure key={state.slot} title={state.title.charAt(0).toLocaleUpperCase() + state.title.slice(1)}
        summary={state.requiresRecovery ? "Needs attention" : state.reference ? "Using a Vault key" : "No Vault key selected"}>
        <Slot connection={connection} state={state} />
      </SettingsDisclosure>) : null}
    {!slots.isPending && !slots.isError && states?.length === 0 ? <div className="settings-row"><p>Nothing can use a Vault key yet.</p></div> : null}
  </>;
}
function Slot({ connection, state }: { connection: CoreConnection; state: PrivateCredentialSlotState }) {
  const client = useQueryClient();
  const update = useMutation({
    mutationFn: (input: PrivateCredentialSelectionUpdate) => updatePrivateCredentialSlot(connection, state.slot, input),
    onSuccess: async () => {
      await Promise.all([
        refreshVaultMetadata(client, connection),
        client.invalidateQueries({ queryKey: coreStateKey(connection, "models") }),
      ]);
    },
  });
  return <div className="vault-form">
    <PrivateCredentialSlotField state={state} disabled={update.isPending} onChange={input => update.mutate(input)} />
    {update.isError ? <p role="alert">{update.error.message}</p> : null}
  </div>;
}
