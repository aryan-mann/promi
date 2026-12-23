import { downloadVoxNexus, fetchPrivateCredentialSlots, importVoxNexus, updatePrivateCredentialSlot, voxNexusProgress } from "@promi/client";
import {
  matchesVaultKeyHints, VOICE_OWNER, VOICE_TRANSCRIPTION_SLOT, VOXNEXUS_ACTION, VOXNEXUS_BYTES, VOXNEXUS_DOWNLOAD_SLOT,
  type CoreConnection, type PrivateCredentialSelectionUpdate, type PrivateCredentialSlotState,
} from "@promi/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Download, ExternalLink, LoaderCircle, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { coreStateKey, useCoreConnection } from "../app-state-query.js";
import { invalidateComposerSendAccess, useComposerActionList } from "../composer-actions/actions-query.js";
import { refreshVaultMetadata, useVaultMetadata, vaultMetadataPrefix } from "../vault-query.js";
import { SettingsRow } from "./SettingsSection.js";
import { VaultCreateKey } from "./VaultEntries.js";
import { VaultPasswordUnlock } from "./VaultPasswordUnlock.js";
import { VaultReferenceInput } from "./VaultReferenceInput.js";
import { VaultSetup } from "./VaultSetup.js";
import { Button } from "./ui/button.js";

const modelPage = "https://huggingface.co/voxnexusai/VoxNexus-ASR-en-24M-v1";
const keyStatus: Partial<Record<PrivateCredentialSlotState["status"], string>> = {
  "approval-required": "The key changed. Choose it again.",
  unavailable: "Couldn't check this key. Try again.",
};

function useVoiceSlot(connection: CoreConnection, id: string) {
  return useQuery({
    queryKey: [...vaultMetadataPrefix(connection), "consumers"],
    queryFn: ({ signal }) => fetchPrivateCredentialSlots(connection, signal),
    select: slots => slots.find(slot => slot.slot === id),
    retry: false, gcTime: 0,
  });
}

export function VoiceKey({ connection }: { connection: CoreConnection }) {
  const state = useVoiceSlot(connection, VOICE_TRANSCRIPTION_SLOT).data;
  return state ? <KeyRow connection={connection} state={state} /> : null;
}

function KeyRow({ connection, state }: { connection: CoreConnection; state: PrivateCredentialSlotState }) {
  const client = useQueryClient();
  const download = state.slot === VOXNEXUS_DOWNLOAD_SLOT;
  const update = useMutation({
    mutationFn: (input: PrivateCredentialSelectionUpdate) => updatePrivateCredentialSlot(connection, state.slot, input),
    onSuccess: () => refreshVaultMetadata(client, connection),
    retry: false,
  });
  const target = state.targets[0];
  if (!target) return null;
  const label = download ? "Hugging Face key" : "API key";
  const status = update.error ? <p role="alert" className="settings-result error">{update.error.message}</p>
    : keyStatus[state.status] ? <p className="settings-result">{keyStatus[state.status]}</p> : null;
  return <SettingsRow semanticId="voice-key" title={label}
    info={download ? "Choose a saved key to authorize downloads of the four VoxNexus files from huggingface.co. Dictation runs offline without the key."
      : <>Sent only to <code>{new URL(target.endpoint).host}</code>, as a {target.prefix.trim() || "plain"} token. The key itself stays in your Vault.</>}
    status={status}
    control={<div className="plugin-configuration-key">
      <VaultReferenceInput value={state.reference ?? ""} label={label} hideLabel allowEmpty={false} keyHints={state.keyHints}
        disabled={update.isPending || state.configRevision === null}
        onChange={(_reference, selection) => {
          if (!selection || state.configRevision === null) return;
          update.mutate({ action: "select", expectedConfigRevision: state.configRevision, context: state.context, selection,
            targets: state.targets.map(({ consumer, endpoint }) => ({ consumer, endpoint })) });
        }} />
    </div>} />;
}

/** Reuse the private Vault forms, never pass a key value through Voice or Query. */
function DownloadKey({ connection, state }: { connection: CoreConnection; state: PrivateCredentialSlotState }) {
  const { status, keys } = useVaultMetadata();
  const [open, setOpen] = useState<"gate" | "create">();
  const vault = status.data;
  if (!vault) return <p className="voice-note">{status.isError ? "Could not check the Vault." : "Checking the Vault…"}</p>;
  if (vault.state !== "unlocked") return <details className="voice-vault vault-panel" key={vault.epoch}
    onToggle={event => setOpen(event.currentTarget.open ? "gate" : undefined)}>
    <summary>{vault.state === "locked" ? "Unlock Vault" : "Set up Vault"} for Hugging Face</summary>
    {open === "gate" && (vault.state === "locked" ? <VaultPasswordUnlock connection={connection} status={vault} /> : <VaultSetup connection={connection} />)}
  </details>;
  const suggested = keys.data?.entries.some(entry => matchesVaultKeyHints(entry, state.keyHints));
  if (open === "create" && keys.data && !state.reference) return <div className="vault-panel voice-vault">
    <VaultCreateKey connection={connection} revision={keys.data.revision} preset="hugging-face"
      onClose={() => setOpen(undefined)} />
  </div>;
  return <>
    <KeyRow connection={connection} state={state} />
    {!state.reference && keys.data && (suggested
      ? <p className="voice-setup-note">Choose your saved key to allow this download from huggingface.co.</p>
      : <Button type="button" variant="ghost" size="sm" onClick={() => setOpen("create")}>Add a Hugging Face key</Button>)}
  </>;
}

export function VoxNexusSetup() {
  const connection = useCoreConnection();
  const ready = useComposerActionList().some(action => action.plugin === VOICE_OWNER && action.id === VOXNEXUS_ACTION);
  const [repair, setRepair] = useState(false);
  if (!connection) return <p className="voice-note">Connecting…</p>;
  if (ready && !repair) return <SettingsRow title="English model" info="Recordings are transcribed on the computer running Promi."
    control={<><span className="voice-ready" role="status"><Check size={14} />Installed</span>
      <Button type="button" size="sm" variant="ghost" onClick={() => setRepair(true)}>Reinstall</Button></>} />;
  return <ModelInstaller connection={connection} onClose={ready ? () => setRepair(false) : undefined} />;
}

function ModelInstaller({ connection, onClose }: { connection: CoreConnection; onClose?: () => void }) {
  const client = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const key = useVoiceSlot(connection, VOXNEXUS_DOWNLOAD_SLOT);
  const slot = key.data;
  const install = useMutation({
    mutationFn: async (source: File[] | AbortController) => {
      if (Array.isArray(source)) return importVoxNexus(connection, source);
      if (!slot || slot.status !== "ready" || slot.configRevision === null) throw new Error("Check your Hugging Face key.");
      return downloadVoxNexus(connection, { context: slot.context, configRevision: slot.configRevision }, source.signal);
    },
    retry: false, gcTime: 0, networkMode: "always",
    onSuccess: async () => { await invalidateComposerSendAccess(client, connection); onClose?.(); },
  });
  const progress = useQuery({
    queryKey: [...coreStateKey(connection, "settings"), "voxnexus-progress"],
    queryFn: ({ signal }) => voxNexusProgress(connection, signal),
    refetchInterval: query => install.isPending || query.state.data?.bytes != null ? 800 : false,
    retry: false, gcTime: 0,
  });
  const bytes = progress.data?.bytes;
  const busy = install.isPending || bytes != null;
  const preparing = bytes === VOXNEXUS_BYTES || (install.isPending && Array.isArray(install.variables));
  const cancel = install.isPending && install.variables instanceof AbortController ? install.variables : null;
  const error = install.variables instanceof AbortController && install.variables.signal.aborted ? null : install.error;
  return <div data-semantic-id="voxnexus-setup">
    {!busy && (slot ? <DownloadKey connection={connection} state={slot} /> : key.isError || !key.isPending
      ? <p className="voice-note">Could not check the Hugging Face key. <Button size="sm" variant="ghost" onClick={() => void key.refetch()}>Retry</Button></p> : null)}
    <SettingsRow title="English model" info="Promi verifies the model and prepares the speech libraries using uv. Recordings are transcribed on the computer running Promi."
      control={busy ? <>
        <span role="status" className="voice-ready"><LoaderCircle size={14} className="spin" />{preparing ? "Installing…" : bytes
          ? "Downloading " + Math.floor(100 * bytes / VOXNEXUS_BYTES) + "%" : "Downloading…"}</span>
        {cancel && !preparing && <Button type="button" size="sm" variant="outline" onClick={() => cancel.abort()}>Cancel</Button>}
      </> : <>
        {onClose && <Button type="button" size="sm" variant="ghost" onClick={onClose}>Cancel</Button>}
        <Button type="button" size="sm" disabled={slot?.status !== "ready"} onClick={() => install.mutate(new AbortController())}>
          <Download />{error ? "Try again" : "Download · 30 MB"}</Button>
      </>}
      status={error && <p role="alert" className="settings-result error">{error.message}</p>}>
      {busy ? <progress className="voice-progress" aria-label={preparing ? "Installing model" : "Downloading model"}
        max={VOXNEXUS_BYTES} value={preparing ? undefined : bytes ?? undefined} /> : <>
        <p className="voice-setup-note">First time? <a href={modelPage} target="_blank" rel="noreferrer">Accept the model terms <ExternalLink size={12} /></a> on Hugging Face with the account that owns the key.</p>
        <details className="voice-manual"><summary>Already have the files?</summary>
          <p className="voice-setup-note">Select encoder.onnx, decoder.onnx, joiner.onnx and tokens.txt together from <a href={modelPage + "/tree/4e25a9508c73841d9cf364dc3e807095a3cc2410/offline-int8"} target="_blank" rel="noreferrer">offline-int8</a>.</p>
          <Button type="button" size="sm" variant="outline" onClick={() => input.current?.click()}><Upload />Import files</Button>
          <input type="file" hidden multiple accept=".onnx,.txt" ref={input} aria-label="VoxNexus model files" onChange={event => {
            const files = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = "";
            if (files.length) install.mutate(files);
          }} />
        </details>
      </>}
    </SettingsRow>
  </div>;
}
