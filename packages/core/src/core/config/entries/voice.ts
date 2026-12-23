import { DEFAULT_VOICE_SETTINGS, VOICE_PROVIDERS, canonicalCredentialEndpoint, voiceSettingsSchema, voiceSettingsUpdateSchema, type VoiceSettings, type VoiceSettingsUpdate } from "@promi/protocol";
import { z } from "zod";

import { defineConfig } from "../registry.js";

const storedSchema = voiceSettingsSchema;

/** Voice: dictation's transcription service and the on-device voice that reads replies. The
 * service's key is a separate Vault selection; it is never part of these settings. */
export const voiceConfig = defineConfig({
  key: "core.voice",
  toolAccess: "update",
  appUpdate: ({ voice }) => voice && { operation: "set", input: voice },
  title: "Voice",
  description:
    "Local VoxNexus or cloud dictation, and the on-device voice that reads replies aloud. The service's key is chosen in Settings → Voice. Guide: promi://configs/dictation.md",
  keywords: ["voice", "dictation", "dictate", "speech", "microphone", "mic", "transcribe", "transcription", "provider", "read aloud", "spoken replies", "local voice", "voxnexus", "kokoro", "speed"],
  schemaVersion: 1,
  storedSchema,
  defaultValue: { ...DEFAULT_VOICE_SETTINGS },
  reads: {
    get: {
      description: "Read the voice settings",
      inputSchema: z.object({}).strict(),
      outputSchema: storedSchema,
      run: ({ value }) => value,
    },
  },
  mutations: {
    set: {
      description:
        `Change voice settings: dictation on or off, localDictation (VoxNexus on this computer; download or import required) or the cloud transcription provider (${VOICE_PROVIDERS.map(provider => provider.id).join(", ")}) and model, whether replies use the on-device voice, which voice, and its speed`,
      inputSchema: voiceSettingsUpdateSchema,
      prepare: ({ value }, input) => {
        const next = nextVoiceSettings(storedSchema.parse(value), voiceSettingsUpdateSchema.parse(input));
        return {
          value: next,
          confirmation: { title: "Change voice settings?", message: voiceSummary(next), severity: "normal" },
        };
      },
    },
  },
});

export function nextVoiceSettings(current: VoiceSettings, update: VoiceSettingsUpdate): VoiceSettings {
  const next = { ...current, ...update };
  // Choosing another provider starts from its default model; custom keeps its own route.
  if (update.provider !== undefined && update.provider !== current.provider && update.model === undefined) next.model = "";
  if (next.provider !== "custom") next.endpoint = "";
  if (next.provider !== "" && next.provider !== "custom") {
    const provider = VOICE_PROVIDERS.find(choice => choice.id === next.provider)!;
    if (next.model !== "" && !provider.models.some(choice => choice.id === next.model)) throw new Error(`${provider.label} doesn't offer ${next.model}`);
  }
  return storedSchema.parse(next);
}

function voiceSummary(settings: VoiceSettings): string {
  const provider = VOICE_PROVIDERS.find(choice => choice.id === settings.provider)?.label ?? (settings.provider === "custom" ? "your custom service" : "no service yet");
  const dictation = !settings.dictation ? "Dictation off." : settings.localDictation
    ? "Dictation on this computer with VoxNexus (English only)." : `Dictation on, recordings sent to ${provider}.`;
  const reading = settings.localVoice ? ` Replies read by the on-device voice ${settings.voice} at ${String(settings.speed)}×.` : " Replies read by the browser's voice.";
  return dictation + reading;
}

/** The Voice plugin's saved settings, as core Voice settings. "Auto" is gone, so it becomes unset. */
export function voiceFromPlugin(saved: Readonly<Record<string, string | number | boolean>>, enabled: boolean): VoiceSettings {
  const text = (key: string) => typeof saved[key] === "string" ? saved[key] : "";
  const named = VOICE_PROVIDERS.find(choice => choice.id === saved.provider);
  const customEndpoint = canonicalCredentialEndpoint(text("endpoint"));
  const custom = (saved.provider === "custom" || saved.provider === undefined) && customEndpoint && /^[\w./:@-]{1,200}$/u.test(text("model"));
  const voice = storedSchema.shape.voice.catch(DEFAULT_VOICE_SETTINGS.voice).parse(saved.voice);
  const speed = storedSchema.shape.speed.catch(DEFAULT_VOICE_SETTINGS.speed).parse(saved.speed);
  return {
    dictation: enabled && saved.dictation !== false,
    provider: named ? named.id : custom ? "custom" : "",
    model: named ? (named.models.some(choice => choice.id === saved.transcriptionModel) ? text("transcriptionModel") : "") : custom ? text("model") : "",
    endpoint: custom ? customEndpoint : "",
    ...(typeof saved.liveVoice === "boolean" ? { localVoice: saved.liveVoice } : {}),
    voice, speed,
  };
}
