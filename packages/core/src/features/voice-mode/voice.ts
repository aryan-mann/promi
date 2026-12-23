import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import {
  COHERE_DICTATION_LANGUAGES, DICTATION_LANGUAGES, VOICE_OWNER, VOICE_OWNER_NAME, VOICE_PROVIDERS, VOICE_TRANSCRIPTION_SLOT, VOXNEXUS_ACTION,
  VOXNEXUS_DOWNLOAD_SLOT, VOXNEXUS_FILES, type VoxNexusDownload,
  canonicalCredentialEndpoint, parseVaultReference, voiceProviderModel,
  type ComposerAction, type SpeechOutput, type VoiceSettings,
} from "@promi/protocol";
import { z } from "zod";

import type { ProductConfigStore } from "../../core/config/store.js";
import type { PrivateCredentialSlots, PrivateSlotDefinition } from "../../core/vault/private-slots.js";
import { huggingFaceDownload } from "../../core/vault/hugging-face.js";
import type { CredentialVault } from "../../core/vault/store.js";
import { parseDictationWav } from "../../core/system/contributions/composer-actions.js";
import { createVoxNexus } from "./voxnexus.js";
import { createLocalSpeechOwner, type LocalSpeechPhysicalOptions } from "./local-speech/index.js";

export const MAX_AUDIO_BYTES = 9_600_044; // Five minutes of host-produced 16 kHz mono PCM WAV.
export const MAX_RESPONSE_BYTES = 256 * 1024;
const COHERE_ENDPOINT = VOICE_PROVIDERS[0].endpoint;

export interface VoiceRoute {
  endpoint: string; model: string; transport: "cohere" | "deepgram" | "multipart";
  label: string; keyHints: readonly string[]; languages: readonly string[];
}

/** Where dictation goes for these settings, or undefined until a service is chosen. */
export function voiceRoute(settings: VoiceSettings): VoiceRoute | undefined {
  if (settings.provider === "") return undefined;
  if (settings.provider === "custom") {
    const endpoint = canonicalCredentialEndpoint(settings.endpoint);
    if (!endpoint || !/^[\w./:@-]{1,200}$/u.test(settings.model)) return undefined;
    const cohere = endpoint === COHERE_ENDPOINT;
    return { endpoint, model: settings.model, transport: cohere ? "cohere" : "multipart", label: new URL(endpoint).host,
      keyHints: ["*"], languages: cohere ? COHERE_DICTATION_LANGUAGES : DICTATION_LANGUAGES };
  }
  const provider = VOICE_PROVIDERS.find(choice => choice.id === settings.provider)!;
  return { endpoint: provider.endpoint, model: voiceProviderModel(provider, settings.model), transport: provider.transport, label: provider.label,
    keyHints: provider.keyHints, languages: provider.id === "cohere" ? COHERE_DICTATION_LANGUAGES : DICTATION_LANGUAGES };
}

/** The key slot for a route: one exact destination, and for Deepgram one exact query per language. */
export function voiceSlot(route: VoiceRoute | undefined): PrivateSlotDefinition {
  const base = { slot: VOICE_TRANSCRIPTION_SLOT, title: "Voice transcription", source: VOICE_OWNER_NAME };
  if (!route) return { ...base, supported: false, targets: [] };
  const deepgram = route.transport === "deepgram";
  return { ...base, supported: true, keyHints: route.keyHints, targets: [{
    endpoint: route.endpoint, header: "Authorization", prefix: deepgram ? "Token " : "Bearer ", methods: ["POST"],
    ...(deepgram ? { queries: route.languages.map(language => `?model=${route.model}&language=${language}`) } : {}),
  }] };
}

const recordingSchema = z.object({
  action: z.enum(["dictate", VOXNEXUS_ACTION]), draft: z.object({ text: z.string(), selectionStart: z.number().int().nonnegative(), selectionEnd: z.number().int().nonnegative() }).strict(),
  input: z.object({ kind: z.literal("audio"), path: z.string().min(1).max(4096), mimeType: z.literal("audio/wav"), seconds: z.number().min(0).max(300), language: z.string().regex(/^[a-z]{2}$/u),
    hints: z.array(z.object({ text: z.string().min(1).max(80), soundsLike: z.array(z.string().min(1).max(80)).max(10).optional() }).strict()).max(200) }).strict(),
}).strict();
const plainTranscript = z.object({ text: z.string() }).passthrough();
const deepTranscript = z.object({ results: z.object({ channels: z.array(z.object({ alternatives: z.array(z.object({ transcript: z.string() })) })).min(1) }) });

/** Vocabulary stays local; no draft or vocabulary is sent to the service. */
export function applyHints(text: string, hints: readonly { text: string; soundsLike?: readonly string[] }[]): string {
  const replacements = hints.flatMap(hint => [hint.text, ...(hint.soundsLike ?? [])]
    .map(from => ({ from: from.trim(), to: hint.text.trim() })))
    .filter(({ from, to }) => from && to).sort((a, b) => b.from.length - a.from.length);
  for (const { from, to } of replacements) {
    const words = from.split(/\s+/u).map(word => word.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("[\\s-]+");
    text = text.replace(new RegExp(`(?<![\\p{L}\\p{N}])${words}(?![\\p{L}\\p{N}])`, "giu"), () => to);
  }
  return text;
}

async function readRecording(path: string, directory: string, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  const root = await realpath(directory), canonical = await realpath(path), rel = relative(root, canonical);
  if (canonical !== path || !rel || isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`)) throw new Error("Recording is not a current private composer input");
  signal.throwIfAborted();
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size < 44 || stat.size > MAX_AUDIO_BYTES) throw new Error("Invalid recording");
    const bytes = new Uint8Array(stat.size + 1);
    let length = 0;
    while (length < bytes.length) { signal.throwIfAborted(); const read = await file.read(bytes, length, bytes.length - length, null); if (!read.bytesRead) break; length += read.bytesRead; }
    if (length !== stat.size) throw new Error("Recording changed");
    return bytes.slice(0, length);
  } finally { await file.close(); }
}

async function boundedText(response: Response, signal: AbortSignal): Promise<string> {
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > MAX_RESPONSE_BYTES) { await response.body?.cancel(); throw new Error("Transcription unavailable"); }
  const reader = response.body.getReader(), chunks: Uint8Array[] = []; let size = 0;
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    for (;;) { signal.throwIfAborted(); const part = await reader.read(); if (part.done) break; size += part.value.byteLength; if (size > MAX_RESPONSE_BYTES) throw new Error("Transcription response too large"); chunks.push(part.value); }
    signal.throwIfAborted(); return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  } finally { signal.removeEventListener("abort", abort); await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

const LEGACY_KEY_LABEL = /^(?:voice-mode|Voice) · Transcription API key$/u;

/**
 * Voice, as part of Promi: the composer's Dictate action and the on-device voice for replies.
 * Recordings go only to the chosen service, with the key chosen for exactly that destination.
 */
export function createNativeVoice(o: {
  config: ProductConfigStore; slots: PrivateCredentialSlots; vault: CredentialVault;
  paths: { cacheDir: string; agentDir: string };
  speechPhysical?: LocalSpeechPhysicalOptions;
  onDiagnostic?(message: string): void;
}) {
  const speech = createLocalSpeechOwner(o.speechPhysical);
  const local = createVoxNexus(o.paths.cacheDir);
  const download = huggingFaceDownload(o.slots, o.vault, {
    slot: VOXNEXUS_DOWNLOAD_SLOT, title: "VoxNexus model download",
    repository: "voxnexusai/VoxNexus-ASR-en-24M-v1", revision: "4e25a9508c73841d9cf364dc3e807095a3cc2410",
    files: VOXNEXUS_FILES.map(({ name, bytes }) => ({ path: "offline-int8/" + name, bytes, raw: name === "tokens.txt" })),
  });
  let received: number | null = null;
  let localLifetime = new AbortController();
  const recordings = join(o.paths.cacheDir, "composer-actions");
  let release: (() => void) | undefined, closed = false, defined = "", migrating: Promise<void> | undefined;
  const settings = () => o.config.voice();

  // The retired plugin's settings moved into core when the config loaded; its key approval
  // follows once the Vault is unlocked (see migrateKey).
  // Preserve the saved cloud slot while Local is in use; only cloud actions may open it.
  const define = () => {
    const definition = voiceSlot(voiceRoute(settings()));
    const signature = JSON.stringify(definition);
    if (signature === defined) return;
    defined = signature; o.slots.define(definition);
  };
  define();
  const unsubscribe = o.config.subscribe(() => {
    if (closed) return;
    if (!settings().localDictation || !settings().dictation) {
      localLifetime.abort(); local.stop(); localLifetime = new AbortController();
    }
    define(); void migrateKey();
  });

  /** The person chose this key for Voice before; approve it for the same service in core. */
  function migrateKey(): Promise<void> {
    migrating ??= (async () => {
      const legacy = o.config.snapshot().value.plugins.configurations[VOICE_OWNER];
      if (!legacy) return;
      const reference = typeof legacy.apiKey === "string" ? legacy.apiKey : "";
      const forget = () => { try { o.config.forgetPlugin(VOICE_OWNER); } catch { /* Retried on the next change. */ } };
      const key = reference ? parseVaultReference(reference) : undefined;
      if (!key || Object.hasOwn(o.config.privateCredentialSelections().references, VOICE_TRANSCRIPTION_SLOT) || !voiceRoute(settings())) return forget();
      const status = await o.vault.status();
      if (status.state !== "unlocked") return; // Tried again when the Vault changes.
      const entry = (await o.vault.list()).entries.find(candidate => candidate.key === key);
      if (!entry || !entry.usedBy.some(label => LEGACY_KEY_LABEL.test(label))) return forget();
      const slot = await o.slots.metadata(VOICE_TRANSCRIPTION_SLOT);
      if (slot.configRevision === null || slot.targets.length === 0) return;
      await o.slots.select(VOICE_TRANSCRIPTION_SLOT, { action: "select", expectedConfigRevision: slot.configRevision, context: slot.context,
        selection: { reference, entryId: entry.id, revision: status.revision }, targets: slot.targets.map(({ consumer, endpoint }) => ({ consumer, endpoint })) });
      forget();
    })().catch(() => { o.onDiagnostic?.("Voice couldn't carry over its transcription key yet. Choose it again in Settings → Voice if dictation asks for a key."); })
      .finally(() => { migrating = undefined; });
    return migrating;
  }

  const dictateAction = (): (Omit<ComposerAction, "sendAllowed"> & { tool: string }) | undefined => {
    const current = settings();
    if (closed || !current.dictation) return undefined;
    const languages = current.localDictation ? ["en"] : voiceRoute(current)?.languages;
    if (!languages) return undefined;
    // The action ID binds a recording to its mode even when another client changes Settings.
    return { plugin: VOICE_OWNER, pluginName: VOICE_OWNER_NAME, id: current.localDictation ? VOXNEXUS_ACTION : "dictate",
      label: "Dictate", icon: "mic", input: "audio", result: "insert", languages: [...languages], tool: "transcribe" };
  };
  return {
    migrateKey,
    voxNexusProgress: () => received,
    async importVoxNexus(source: Buffer | VoxNexusDownload, signal: AbortSignal) {
      if (dictateAction()?.id !== VOXNEXUS_ACTION) throw new Error("Choose Local in Settings → Voice first.");
      if (received !== null) throw new Error("VoxNexus is already being installed.");
      const lifetime = AbortSignal.any([signal, localLifetime.signal]);
      received = 0;
      try {
        const data = Buffer.isBuffer(source) ? source : await download(source, lifetime, bytes => { received = bytes; });
        lifetime.throwIfAborted();
        received = data.length;
        await local.install(data, lifetime);
      } catch (error) {
        if (lifetime.aborted) throw new Error("Installation cancelled.");
        if (error instanceof Error && !("code" in error)) throw error;
        throw new Error("Could not save the model. Check free space and permissions, then try again.");
      } finally { received = null; }
    },
    /** Never downloads or contacts the service during discovery. */
    async composerAction(): Promise<ReturnType<typeof dictateAction>> {
      const action = dictateAction();
      if (!action) return undefined;
      if (action.id === VOXNEXUS_ACTION) return local.installed() ? action : undefined;
      try { return (await o.slots.metadata(VOICE_TRANSCRIPTION_SLOT)).status === "ready" && dictateAction()?.id === action.id ? action : undefined; } catch { return undefined; }
    },
    offersDictation(actionId?: string): boolean {
      const action = dictateAction();
      return !!action && (!actionId || actionId === action.id);
    },
    async transcribe(params: unknown, abort: AbortSignal): Promise<string> {
      if (closed) throw new Error("Voice is closed");
      const { action, input } = recordingSchema.parse(params);
      if (dictateAction()?.id !== action) throw new Error("Check your transcription engine in Settings → Voice.");
      if (action === VOXNEXUS_ACTION) {
        if (input.language !== "en") throw new Error("VoxNexus transcribes English only.");
        const signal = AbortSignal.any([abort, localLifetime.signal, AbortSignal.timeout(60_000)]);
        const bytes = await readRecording(input.path, recordings, signal);
        try {
          const { samples } = parseDictationWav(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
          const text = await local.transcribe(samples, signal);
          signal.throwIfAborted();
          return applyHints(text.trim(), input.hints);
        } finally { bytes.fill(0); }
      }
      const route = voiceRoute(settings());
      if (!route) throw new Error("Choose a transcription service in Settings → Voice.");
      if (!route.languages.includes(input.language)) throw new Error(`${route.label} can't transcribe this language.`);
      const url = route.transport === "deepgram" ? `${route.endpoint}?model=${route.model}&language=${input.language}` : route.endpoint;
      const signal = AbortSignal.any([abort, AbortSignal.timeout(60_000)]);
      const op = await o.slots.open(VOICE_TRANSCRIPTION_SLOT, { signal }).catch(() => { throw new Error("Choose or unlock the transcription key in Settings → Voice."); });
      let bytes: Uint8Array<ArrayBuffer> | undefined;
      try {
        bytes = await readRecording(input.path, recordings, signal); op.assertCurrent();
        if (dictateAction()?.id !== action) throw new Error("Dictation changed.");
        let body: FormData | Blob;
        if (route.transport === "deepgram") body = new Blob([bytes], { type: "audio/wav" });
        else {
          const form = new FormData(); form.set("model", route.model); form.set("language", input.language);
          if (route.transport !== "cohere") form.set("response_format", "json");
          form.set("file", new Blob([bytes], { type: "audio/wav" }), "recording.wav"); body = form;
        }
        const response = await op.fetch(url, { method: "POST", signal, headers: { Accept: "application/json", ...(route.transport === "deepgram" ? { "Content-Type": "audio/wav" } : {}) }, body });
        const json: unknown = JSON.parse(await boundedText(response, signal));
        const text = route.transport === "deepgram" ? deepTranscript.parse(json).results.channels[0]?.alternatives[0]?.transcript : plainTranscript.parse(json).text;
        if (text === undefined) throw new Error("Invalid transcription");
        await op.assertFresh(); signal.throwIfAborted();
        return applyHints(text.trim(), input.hints);
      } catch { throw new Error(signal.aborted ? "Dictation cancelled or timed out" : "Could not transcribe recording; no automatic retry"); }
      finally { bytes?.fill(0); op.dispose(); }
    },
    /** The on-device voice once chosen; before the first choice, a setup offer when asked for. */
    speechOutputs(includeSetupOffers = false): SpeechOutput[] {
      const chosen = settings().localVoice;
      const output = { plugin: VOICE_OWNER, pluginName: VOICE_OWNER_NAME, id: "voice", label: "Local voice" };
      if (chosen === true) return [output];
      if (chosen === undefined && includeSetupOffers) return [{ ...output, setup: { title: "Use local voice?", confirmLabel: "Use local voice",
        description: "Downloads a voice model the first time. You can keep using your browser's voice instead.", setting: "localVoice", settingTitle: "Local voice" } }];
      return [];
    },
    /** One sentence as WAV; empty text only prepares the voice (which may download it). */
    async speak(text: string, signal: AbortSignal): Promise<{ audio?: { mimeType: "audio/wav"; data: string } }> {
      if (closed) throw new Error("Voice is closed");
      const current = settings();
      if (current.localVoice !== true) throw new Error("Local voice is off. Turn it on in Settings → Voice first.");
      release ??= speech.hold();
      if (!text.trim()) { await speech.prepare(o.paths.agentDir); signal.throwIfAborted(); return {}; }
      const result = await speech.speak(o.paths.agentDir, { text: text.trim(), voice: current.voice, speed: current.speed }, signal);
      signal.throwIfAborted();
      return { audio: { mimeType: "audio/wav", data: result.wav.toString("base64") } };
    },
    close(): void { closed = true; unsubscribe(); localLifetime.abort(); local.stop(); release?.(); release = undefined; speech.close(); },
  };
}
export type NativeVoice = ReturnType<typeof createNativeVoice>;
