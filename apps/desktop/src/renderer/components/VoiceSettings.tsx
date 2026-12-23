import "./voice-settings.css";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { setComposerSendAllowed, updateConfig } from "@promi/client";
import {
  COHERE_DICTATION_LANGUAGES, DICTATION_LANGUAGES, LOCAL_VOICES, VOICE_OWNER, VOICE_PROVIDERS,
  voiceProviderModel, type CoreConnection, type CoreStateEnvelope, type VoiceSettingsUpdate,
} from "@promi/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { useState } from "react";

import { invalidateCoreState, settingsStateOptions, useCoreConnection } from "../app-state-query.js";
import { composerSendApprovalsOptions, invalidateComposerSendAccess } from "../composer-actions/actions-query.js";
import { formatVocabulary, parseVocabulary } from "../composer-actions/vocabulary.js";
import { refreshVaultMetadata } from "../vault-query.js";
import { useSettingsDraft } from "./SettingsDraftGuard.js";
import { SettingsDisclosure, SettingsIconButton, SettingsRow, SettingsSection } from "./SettingsSection.js";
import { VoiceKey, VoxNexusSetup } from "./VoiceModels.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select.js";
import { Switch } from "./ui/switch.js";
import { Textarea } from "./ui/textarea.js";

type SettingsEnvelope = Extract<CoreStateEnvelope, { section: "settings" }>;
const selectSettings = (state: SettingsEnvelope) => ({ voice: state.state.config.value.voice, dictation: state.state.config.value.dictation });
const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2] as const;

function languageName(code: string): string {
  try { return new Intl.DisplayNames([navigator.language || "en"], { type: "language" }).of(code) ?? code; }
  catch { return code; }
}
/** "bf_emma" → "Emma · British, female". */
function voiceName(id: string): string {
  const [kind = "", name = id] = id.split("_");
  const accent = kind[0] === "b" ? "British" : "American", gender = kind[1] === "m" ? "male" : "female";
  return `${name.charAt(0).toLocaleUpperCase()}${name.slice(1)} · ${accent}, ${gender}`;
}
const speedName = (speed: number) => `${String(speed)}×`;

function ModePicker<T extends string>({ label, modes, value, disabled, onChange }: {
  label: string; modes: readonly T[]; value: T; disabled: boolean; onChange(mode: T): void;
}) {
  return <RadioGroup<T> className="voice-modes" data-semantic-id="voice-mode-picker" aria-label={label}
    value={value} disabled={disabled} onValueChange={onChange}>
    {modes.map(mode => <Radio.Root key={mode} value={mode}>{mode}</Radio.Root>)}
  </RadioGroup>;
}

function VoiceEngine({ name, label }: { name: string; label: string }) {
  return <SettingsRow title="Voice engine" control={<Select value={name}>
    <SelectTrigger aria-label={label} className="settings-value-select"><SelectValue>{name}</SelectValue></SelectTrigger>
    <SelectContent align="end"><SelectItem value={name}>{name}</SelectItem></SelectContent>
  </Select>} />;
}

export function VoiceSettings() {
  const connection = useCoreConnection();
  const queryClient = useQueryClient();
  const settings = useQuery({ ...settingsStateOptions(connection), select: selectSettings }).data;
  const save = useMutation({
    mutationFn: async (update: VoiceSettingsUpdate) => {
      if (!connection) throw new Error("Promi is still connecting");
      return updateConfig(connection, { voice: update });
    },
    // The settings refresh (which also reaches the key slot) follows; don't hold the controls for it.
    onSuccess: () => { if (connection) void refreshVaultMetadata(queryClient, connection); },
  });
  if (!settings) return null;
  const { voice } = settings;
  const provider = VOICE_PROVIDERS.find((choice) => choice.id === voice.provider);
  const busy = !connection || save.isPending;
  const error = save.error ? <p role="alert" className="settings-result error">{save.error.message}</p> : null;
  const languages = provider?.id === "cohere" || voice.endpoint === VOICE_PROVIDERS[0].endpoint ? COHERE_DICTATION_LANGUAGES : DICTATION_LANGUAGES;
  const service = provider?.label ?? (voice.provider === "custom" ? "Custom" : undefined);

  const mode = !voice.dictation ? "Off" : voice.localDictation ? "Local" : "Cloud";
  return <div className="voice-settings" data-semantic-id="voice-settings">
    {error}
    <SettingsSection title="Speech to text" action={<ModePicker label="Speech to text" modes={["Off", "Local", "Cloud"] as const}
      value={mode} disabled={busy} onChange={choice => save.mutate(choice === "Off" ? { dictation: false } : { dictation: true, localDictation: choice === "Local" })} />}>
      <div data-semantic-id="voice-dictation-settings">
        {mode === "Off" ? <p className="voice-note">Dictation is off. You can still listen to replies.</p> : mode === "Local" ? <>
          <VoiceEngine name="VoxNexus" label="Local transcription engine" />
          <div className="voice-inset" data-semantic-id="local-transcription-options"><VoxNexusSetup /></div>
        </> : <>
          <SettingsRow title="Voice engine" info="Recordings go to this service. Choose its API key from your Vault."
            control={<Select value={voice.provider} onValueChange={next => {
              const choice = VOICE_PROVIDERS.find(item => item.id === next);
              if (choice && choice.id !== voice.provider) save.mutate({ provider: choice.id });
            }}>
              <SelectTrigger className="settings-value-select" aria-label="Transcription service" disabled={busy}>
                <SelectValue>{service ?? "Choose…"}</SelectValue>
              </SelectTrigger>
              <SelectContent align="end">
                {voice.provider === "custom" ? <SelectItem value="custom">Custom</SelectItem> : null}
                {VOICE_PROVIDERS.map(choice => <SelectItem key={choice.id} value={choice.id}>{choice.label}</SelectItem>)}
              </SelectContent>
            </Select>} />
          {service && <div className="voice-inset" data-semantic-id="cloud-transcription-options">
            {provider && provider.models.length > 1 ? <SettingsRow title="Model"
              control={<Select value={voiceProviderModel(provider, voice.model)} onValueChange={(next) => {
                if (typeof next === "string") save.mutate({ model: next });
              }}>
                <SelectTrigger className="settings-value-select" aria-label="Transcription model" disabled={busy}>
                  <SelectValue>{provider.models.find((model) => model.id === voiceProviderModel(provider, voice.model))?.name}</SelectValue>
                </SelectTrigger>
                <SelectContent align="end">
                  {provider.models.map((model) => <SelectItem key={model.id} value={model.id}>{model.name}</SelectItem>)}
                </SelectContent>
              </Select>} /> : null}
            {voice.provider === "custom" ? <SettingsRow title="Custom service"
              info="Set up before Voice was part of Promi. Choose a listed service to replace it."
              control={<code className="settings-value-code" title={voice.endpoint}>{voice.model} · {voice.endpoint ? new URL(voice.endpoint).host : ""}</code>} /> : null}
            {connection && <VoiceKey connection={connection} />}
            <DictationLanguage connection={connection} languages={languages} language={settings.dictation.language} service={service} />
          </div>}
        </>}
        {voice.dictation && (voice.localDictation || service) ? <>
          <DictationWords connection={connection} dictation={settings.dictation} />
          <SendRightAway connection={connection} />
        </> : null}
      </div>
    </SettingsSection>
    <SettingsSection title="Text to speech" action={<ModePicker label="Text to speech" modes={["Browser", "Local"] as const}
      value={voice.localVoice ? "Local" : "Browser"} disabled={busy} onChange={choice => save.mutate({ localVoice: choice === "Local" })} />}>
      <div data-semantic-id="voice-reply-settings">
        {voice.localVoice ? <>
          <VoiceEngine name="Kokoro" label="Local speech engine" />
          <div className="voice-inset" data-semantic-id="kokoro-options">
            <SettingsRow title="Voice" control={<Select value={voice.voice} onValueChange={(next) => {
              const choice = LOCAL_VOICES.find(id => id === next);
              if (choice && choice !== voice.voice) save.mutate({ voice: choice });
            }}>
              <SelectTrigger className="settings-value-select" aria-label="Voice" disabled={busy}><SelectValue>{voiceName(voice.voice).split(" · ")[0]}</SelectValue></SelectTrigger>
              <SelectContent align="end">{LOCAL_VOICES.map((id) => <SelectItem key={id} value={id}>{voiceName(id)}</SelectItem>)}</SelectContent>
            </Select>} />
            <SettingsRow title="Speed" control={<Select value={String(voice.speed)} onValueChange={(next) => {
              const speed = Number(next);
              if (Number.isFinite(speed) && speed !== voice.speed) save.mutate({ speed });
            }}>
              <SelectTrigger className="settings-value-select" aria-label="Speaking speed" disabled={busy}><SelectValue>{speedName(voice.speed)}</SelectValue></SelectTrigger>
              <SelectContent align="end">
                {[...new Set([...SPEEDS, voice.speed])].sort((a, b) => a - b).map((speed) => <SelectItem key={speed} value={String(speed)}>{speedName(speed)}</SelectItem>)}
              </SelectContent>
            </Select>} />
            <p className="voice-note">English · Downloads 120 MB of voices and installs speech libraries with uv on first use.</p>
          </div>
        </> : <p className="voice-note">Uses your browser’s voice. Some browsers send reply text to an online service.</p>}
      </div>
    </SettingsSection>
  </div>;
}

function DictationLanguage({ connection, language, languages, service }: {
  connection: CoreConnection | undefined; language: string; languages: readonly string[]; service: string;
}) {
  const queryClient = useQueryClient();
  const save = useMutation({
    mutationFn: async (update: { language: string }) => {
      if (!connection) throw new Error("Promi is still connecting");
      return updateConfig(connection, { dictation: update });
    },
    onSuccess: () => { if (connection) void invalidateCoreState(queryClient, connection, "settings"); },
  });
  const choices = [...new Set([language, ...languages])].sort((a, b) => languageName(a).localeCompare(languageName(b)));
  return <SettingsRow title="Spoken language" info={`The language you speak. ${service} transcribes it.`}
      status={save.error ? <p role="alert" className="settings-result error">{save.error.message}</p>
        : !languages.includes(language) ? <p className="settings-result">{service} can't transcribe this language.</p> : null}
      control={<Select value={language} onValueChange={(value) => {
        if (typeof value === "string" && value !== language) save.mutate({ language: value });
      }}>
        <SelectTrigger className="settings-value-select" aria-label="Dictation language" disabled={!connection || save.isPending}>
          <SelectValue>{languageName(language)}</SelectValue>
        </SelectTrigger>
        <SelectContent align="end">{choices.map((code) => <SelectItem key={code} value={code}>{languageName(code)}</SelectItem>)}</SelectContent>
      </Select>} />;
}

function DictationWords({ connection, dictation }: {
  connection: CoreConnection | undefined; dictation: { vocabulary: ReturnType<typeof parseVocabulary> };
}) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<string>();
  const saved = formatVocabulary(dictation.vocabulary);
  useSettingsDraft(draft !== undefined && draft !== saved);
  const save = useMutation({
    mutationFn: async (update: { vocabulary: ReturnType<typeof parseVocabulary> }) => {
      if (!connection) throw new Error("Promi is still connecting");
      return updateConfig(connection, { dictation: update });
    },
    onSuccess: () => {
      setDraft(undefined);
      if (connection) void invalidateCoreState(queryClient, connection, "settings");
    },
  });
  const vocabulary = draft ?? saved;
  return <SettingsDisclosure title="Words to spell right" summary={`${parseVocabulary(saved).length} words`}>
      <SettingsRow title="Vocabulary" status={save.error ? <p role="alert" className="settings-result error">{save.error.message}</p> : null} htmlFor="dictation-vocabulary" description="One per line."
        info={<>Add what a word is misheard as after <code>=</code>, for example <code>Supercomb = super comb</code>. Promi fixes these after transcribing; they aren’t sent to a transcription service.</>}
        control={draft !== undefined && draft !== saved ? <SettingsIconButton label="Save words" icon={Check} tone="primary" disabled={!connection || save.isPending}
          onClick={() => save.mutate({ vocabulary: parseVocabulary(vocabulary) })} /> : null}>
        <Textarea id="dictation-vocabulary" value={vocabulary} rows={4} maxLength={20_000} spellCheck={false}
          placeholder={"Promi\nSupercomb = super comb"} disabled={save.isPending}
          onChange={(event) => setDraft(event.target.value)} />
      </SettingsRow>
    </SettingsDisclosure>;
}

/** Whether voice mode may send what you say without showing it first. Promi asks the first time. */
function SendRightAway({ connection }: { connection: CoreConnection | undefined }) {
  const queryClient = useQueryClient();
  const allowed = useQuery({
    ...composerSendApprovalsOptions(connection),
    select: (approvals) => approvals.some((entry) => entry.plugin === VOICE_OWNER),
  }).data;
  const change = useMutation({
    mutationFn: (allow: boolean) => {
      if (!connection) throw new Error("Promi is still connecting");
      return setComposerSendAllowed(connection, VOICE_OWNER, allow);
    },
    onSuccess: () => invalidateComposerSendAccess(queryClient, connection),
  });
  if (allowed === undefined) return null;
  return <SettingsRow title="Send right away"
    info="In voice mode, sends what you say as soon as you let go of Space, without showing it to you first. Off means Promi asks the next time."
    status={change.error ? <p role="alert" className="settings-result error">{change.error.message}</p> : null}
    control={<Switch checked={allowed} disabled={!connection || change.isPending} aria-label="Send right away" onCheckedChange={(allow) => change.mutate(allow)} />} />;
}
