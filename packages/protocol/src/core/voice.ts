import { z } from "zod";

/** Voice is part of Promi. Its composer action and voice keep this owner id, so existing
 * "allowed to send" approvals keep working; no plugin may use it. */
export const VOICE_OWNER = "voice-mode";
export const VOICE_OWNER_NAME = "Voice";
/** The Vault selection for the transcription service. */
export const VOICE_TRANSCRIPTION_SLOT = "voice:transcription";

/** Fixed wire order for the publisher's offline-int8 bundle. Only model data, no paths or executable files. */
export const VOXNEXUS_FILES = [
  { name: "encoder.onnx", bytes: 30_032_097 },
  { name: "decoder.onnx", bytes: 671_761 },
  { name: "joiner.onnx", bytes: 391_513 },
  { name: "tokens.txt", bytes: 7_874 },
] as const;
export const VOXNEXUS_BYTES = VOXNEXUS_FILES.reduce((total, file) => total + file.bytes, 0);
export const VOXNEXUS_PATH = "/app/voice/voxnexus";
export const VOXNEXUS_DOWNLOAD_SLOT = "voice:voxnexus-download";
export const VOXNEXUS_DOWNLOAD_PATH = VOXNEXUS_PATH + "/download";
/** The currently displayed permission, never a URL, key or file supplied by the client. */
export const voxNexusDownloadSchema = z.object({
  context: z.string().regex(/^[a-f0-9]{64}$/u),
  configRevision: z.number().int().nonnegative(),
}).strict();
export type VoxNexusDownload = z.infer<typeof voxNexusDownloadSchema>;
export const voxNexusProgressSchema = z.object({
  bytes: z.number().int().min(0).max(VOXNEXUS_BYTES).nullable(),
}).strict();
export const VOXNEXUS_ACTION = "dictate-voxnexus";

/** Two-letter codes dictation can use with services that take a language. */
export const DICTATION_LANGUAGES = [
  "ar", "bg", "ca", "cs", "da", "de", "el", "en", "es", "et", "fi", "fr", "hi", "hu", "id", "it", "ja", "ko",
  "lt", "lv", "ms", "nl", "no", "pl", "pt", "ro", "ru", "sk", "sv", "th", "tr", "uk", "vi", "zh",
] as const;
export const COHERE_DICTATION_LANGUAGES = ["en", "de", "fr", "it", "es", "pt", "el", "nl", "pl", "vi", "zh", "ar", "ja", "ko"] as const;

/** Audited prerecorded-audio services. Endpoints and models are fixed. */
export const VOICE_PROVIDERS = [
  { id: "cohere", label: "Cohere", endpoint: "https://api.cohere.com/v2/audio/transcriptions", transport: "cohere",
    models: [{ id: "cohere-transcribe-03-2026", name: "Cohere Transcribe" }], keyHints: ["cohere.api_key", "CO_API_KEY", "COHERE_API_KEY"] },
  { id: "deepgram", label: "Deepgram", endpoint: "https://api.deepgram.com/v1/listen", transport: "deepgram",
    models: [{ id: "nova-3", name: "Nova 3" }], keyHints: ["deepgram.api_key", "DEEPGRAM_API_KEY"] },
  { id: "groq", label: "Groq", endpoint: "https://api.groq.com/openai/v1/audio/transcriptions", transport: "multipart",
    models: [{ id: "whisper-large-v3-turbo", name: "Whisper Large V3 Turbo" }, { id: "whisper-large-v3", name: "Whisper Large V3" }], keyHints: ["groq.api_key", "GROQ_API_KEY"] },
  { id: "openai", label: "OpenAI", endpoint: "https://api.openai.com/v1/audio/transcriptions", transport: "multipart",
    models: [{ id: "whisper-1", name: "Whisper" }, { id: "gpt-4o-transcribe", name: "GPT-4o Transcribe" }, { id: "gpt-4o-mini-transcribe", name: "GPT-4o Mini Transcribe" }],
    keyHints: ["openai.api_key", "OPENAI_API_KEY"] },
  { id: "openrouter", label: "OpenRouter", endpoint: "https://openrouter.ai/api/v1/audio/transcriptions", transport: "multipart",
    models: [{ id: "openai/whisper-1", name: "OpenAI Whisper" }], keyHints: ["openrouter.api_key", "OPENROUTER_API_KEY"] },
] as const;
export type VoiceProvider = (typeof VOICE_PROVIDERS)[number];
export type VoiceProviderId = VoiceProvider["id"];

/** The local model's English voices, with Kokoro's accent and gender labels. */
export const LOCAL_VOICES = [
  "af_heart", "af_bella", "af_nicole", "af_sarah", "af_sky", "af_nova", "af_river", "af_aoede", "af_kore", "af_alloy", "af_jessica",
  "am_michael", "am_fenrir", "am_puck", "am_echo", "am_eric", "am_liam", "am_onyx", "am_adam",
  "bf_emma", "bf_isabella", "bf_alice", "bf_lily", "bm_george", "bm_fable", "bm_lewis", "bm_daniel",
] as const;

const providerSchema = z.enum(["", "cohere", "deepgram", "groq", "openai", "openrouter", "custom"]);
export const voiceSettingsSchema = z.object({
  /** Keep the cloud route and its exact Vault approval independent of the input mode. */
  localDictation: z.boolean().optional(),
  /** Show the microphone once the selected engine is ready. */
  dictation: z.boolean(),
  /** Empty until chosen. "custom" only keeps a route saved before Voice became part of Promi. */
  provider: providerSchema,
  /** A model from the provider's list (empty means its first), or the custom route's model. */
  model: z.string().max(200),
  /** The custom route's HTTPS endpoint. */
  endpoint: z.string().max(1000),
  /** Read replies with the on-device voice. Absent until the person chooses. */
  localVoice: z.boolean().optional(),
  voice: z.enum(LOCAL_VOICES),
  speed: z.number().min(0.5).max(2),
}).strict();
export type VoiceSettings = z.infer<typeof voiceSettingsSchema>;
export const DEFAULT_VOICE_SETTINGS: VoiceSettings = { dictation: true, provider: "", model: "", endpoint: "", voice: "af_heart", speed: 1 };
export const voiceSettingsUpdateSchema = z.object({
  dictation: z.boolean().optional(),
  localDictation: z.boolean().optional(),
  provider: providerSchema.optional(),
  model: z.string().max(200).optional(),
  endpoint: z.string().max(1000).optional(),
  localVoice: z.boolean().optional(),
  voice: z.enum(LOCAL_VOICES).optional(),
  speed: z.number().min(0.5).max(2).optional(),
}).strict().refine(update => Object.keys(update).length > 0, "Change at least one voice setting");
export type VoiceSettingsUpdate = z.infer<typeof voiceSettingsUpdateSchema>;

/** The provider's model for these settings: the saved one if it is on the list, else its first. */
export function voiceProviderModel(provider: VoiceProvider, model: string): string {
  return provider.models.some(choice => choice.id === model) ? model : provider.models[0].id;
}
