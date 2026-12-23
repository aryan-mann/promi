// Core Voice with a real config store, Vault and key slot. Only the network is synthetic: this
// checks what a recording sends, where, with which key, and how the retired plugin's settings
// and key approval carry over.
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { HUGGING_FACE_KEY, VOXNEXUS_DOWNLOAD_SLOT, VOXNEXUS_ACTION, VOXNEXUS_BYTES, VOICE_OWNER, VOICE_TRANSCRIPTION_SLOT, type VoiceSettings } from "@promi/protocol";
import { ProductConfigStore } from "../src/core/config/store.js";
import { huggingFaceDownload } from "../src/core/vault/hugging-face.js";
import { CredentialVault } from "../src/core/vault/store.js";
import { PrivateCredentialSlots } from "../src/core/vault/private-slots.js";
import { VaultStreamingHttp } from "../src/core/vault/streaming-http.js";
import { applyHints, createNativeVoice } from "../src/features/voice-mode/voice.js";
import { voiceFromPlugin } from "../src/core/config/entries/voice.js";

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
const SECRET = `SYNTHETIC_VOICE_${randomBytes(12).toString("hex")}`;

async function setup(before?: (config: ProductConfigStore) => void) {
  const root = mkdtempSync(join(tmpdir(), "native-voice-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const paths = createAppPaths({ home: join(root, "home"), env: { PROMI_PROFILE_HOME: join(root, "profile") } });
  for (const directory of requiredDirectories(paths)) mkdirSync(directory, { recursive: true });
  if (before) {
    // Settings saved by a version where Voice was a plugin: no Voice entry yet.
    const old = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });
    before(old); old.close();
    const file = JSON.parse(readFileSync(paths.configFile, "utf8")) as { configs: Record<string, unknown> };
    delete file.configs["core.voice"]; writeFileSync(paths.configFile, JSON.stringify(file));
  }
  const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined }); cleanup.push(() => config.close());
  mkdirSync(dirname(paths.vaultFile), { recursive: true }); chmodSync(dirname(paths.vaultFile), 0o700);
  const vault = new CredentialVault({ path: paths.vaultFile }); cleanup.push(() => vault.close());
  await vault.setup(randomBytes(32).toString("hex"));
  const sent: Array<{ url: string; headers: Headers; body: string }> = [];
  let reply: () => Response = () => Response.json({ text: " ask pro me " });
  const network: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    sent.push({ url: request.url, headers: request.headers, body: await request.text() });
    return reply();
  };
  const slots = new PrivateCredentialSlots(config, new VaultStreamingHttp(network)); slots.attach(vault); cleanup.push(() => slots.close());
  const voice = createNativeVoice({ config, slots, vault, paths }); cleanup.push(() => voice.close());
  const recordings = join(paths.cacheDir, "composer-actions"); mkdirSync(recordings, { recursive: true });
  const recording = (language = "en") => {
    const path = join(realpathSync(recordings), `${randomBytes(4).toString("hex")}.wav`); writeFileSync(path, Buffer.alloc(64));
    return { action: "dictate", draft: { text: "", selectionStart: 0, selectionEnd: 0 },
      input: { kind: "audio", path, mimeType: "audio/wav", seconds: 1, language, hints: [{ text: "Promi", soundsLike: ["pro me"] }] } };
  };
  const set = (update: Partial<VoiceSettings>) => config.update({ voice: update });
  const addKey = async () => vault.create({ key: "speech.api_key", value: SECRET, expectedRevision: (await vault.status()).revision });
  const choose = async () => {
    const entry = await addKey(), slot = await slots.metadata(VOICE_TRANSCRIPTION_SLOT);
    await slots.select(VOICE_TRANSCRIPTION_SLOT, { action: "select", expectedConfigRevision: slot.configRevision!, context: slot.context,
      selection: { reference: "{{speech.api_key}}", entryId: entry.id, revision: (await vault.status()).revision },
      targets: slot.targets.map(({ consumer, endpoint }) => ({ consumer, endpoint })) });
  };
  return { config, vault, slots, voice, sent, recording, set, addKey, choose, setReply: (next: () => Response) => { reply = next; } };
}

it("carries the plugin's settings over once; Auto and local become unset", () => {
  expect(voiceFromPlugin({ provider: "auto", liveVoice: true, voice: "bf_emma", speed: 1.5 }, true))
    .toEqual({ dictation: true, provider: "", model: "", endpoint: "", localVoice: true, voice: "bf_emma", speed: 1.5 });
  expect(voiceFromPlugin({ provider: "groq", transcriptionModel: "whisper-large-v3", dictation: false }, true))
    .toMatchObject({ dictation: false, provider: "groq", model: "whisper-large-v3" });
  expect(voiceFromPlugin({ provider: "custom", endpoint: "https://speech.example/v1/audio/transcriptions", model: "m1" }, true))
    .toMatchObject({ provider: "custom", endpoint: "https://speech.example/v1/audio/transcriptions", model: "m1" });
  // A plugin that was off leaves dictation off; unknown voices and bad speeds fall back.
  expect(voiceFromPlugin({ provider: "openai", voice: "nope", speed: 9 }, false)).toMatchObject({ dictation: false, voice: "af_heart", speed: 1 });
  expect(voiceFromPlugin({}, true)).not.toHaveProperty("localVoice");
});

it("offers Dictate only with a service and a ready key, and sends the recording only there", async () => {
  const t = await setup();
  expect(await t.voice.composerAction()).toBeUndefined();
  t.set({ provider: "cohere" });
  expect(await t.voice.composerAction()).toBeUndefined();
  await expect(t.voice.transcribe(t.recording(), new AbortController().signal)).rejects.toThrow(/Settings → Voice/);
  expect(t.sent).toHaveLength(0);

  await t.choose();
  expect(await t.voice.composerAction()).toMatchObject({ plugin: VOICE_OWNER, id: "dictate", input: "audio" });
  expect(await t.voice.transcribe(t.recording(), new AbortController().signal)).toBe("ask Promi");
  expect(t.sent).toHaveLength(1);
  expect(t.sent[0]!.url).toBe("https://api.cohere.com/v2/audio/transcriptions");
  expect(t.sent[0]!.headers.get("authorization")).toBe(`Bearer ${SECRET}`);
  expect(t.sent[0]!.body).toContain("cohere-transcribe-03-2026");
  expect(t.sent[0]!.body).not.toContain("Promi"); // Vocabulary stays local.
  // A language the service can't take fails before anything is sent.
  await expect(t.voice.transcribe(t.recording("hu"), new AbortController().signal)).rejects.toThrow(/language/);
  expect(t.sent).toHaveLength(1);
  // Errors never echo what the service said.
  t.setReply(() => new Response(`bad key ${SECRET}`, { status: 401 }));
  const failure = await t.voice.transcribe(t.recording(), new AbortController().signal).catch((error: Error) => error);
  expect(String(failure)).toMatch(/Could not transcribe/); expect(String(failure)).not.toContain(SECRET);

  // Another service is a new destination: the old approval doesn't follow it.
  t.set({ provider: "openai" });
  expect(await t.voice.composerAction()).toBeUndefined();
  t.set({ dictation: false, provider: "cohere" });
  expect(await t.voice.composerAction()).toBeUndefined();
});

it("calls Deepgram with only its exact model and language query", async () => {
  const t = await setup();
  t.set({ provider: "deepgram" }); await t.choose();
  t.setReply(() => Response.json({ results: { channels: [{ alternatives: [{ transcript: "hallo" }] }] } }));
  expect(await t.voice.transcribe(t.recording("de"), new AbortController().signal)).toBe("hallo");
  expect(t.sent[0]!.url).toBe("https://api.deepgram.com/v1/listen?model=nova-3&language=de");
  expect(t.sent[0]!.headers.get("authorization")).toBe(`Token ${SECRET}`);
  // The key can't be sent to the bare endpoint or with another query.
  const op = await t.slots.open(VOICE_TRANSCRIPTION_SLOT);
  try {
    await expect(op.fetch("https://api.deepgram.com/v1/listen", { method: "POST" })).rejects.toThrow();
    await expect(op.fetch("https://api.deepgram.com/v1/listen?model=nova-3&language=de&callback=x", { method: "POST" })).rejects.toThrow();
  } finally { op.dispose(); }
  expect(t.sent).toHaveLength(1);
});

it("moves the plugin's key approval to Voice for the same service, then forgets the plugin", async () => {
  let entryId = "";
  const t = await setup(config => {
    config.setPluginOverride(VOICE_OWNER, true);
    config.setPluginConfiguration(VOICE_OWNER, { provider: "cohere", apiKey: "{{speech.api_key}}", liveVoice: false });
  });
  expect(t.config.voice()).toMatchObject({ dictation: true, provider: "cohere", localVoice: false });
  // The plugin's approval, as the plugin manager recorded it.
  entryId = (await t.addKey()).id;
  await t.vault.bindAll("plugin:voice-mode:apiKey:", [{ consumer: "plugin:voice-mode:apiKey:legacy", label: "Voice · Transcription API key" }],
    "{{speech.api_key}}", (await t.vault.status()).revision, { expectedEntryId: entryId });
  await t.voice.migrateKey();
  expect((await t.slots.metadata(VOICE_TRANSCRIPTION_SLOT)).status).toBe("ready");
  expect(t.config.snapshot().value.plugins.configurations).not.toHaveProperty(VOICE_OWNER);
  expect(t.config.snapshot().value.plugins.overrides).not.toHaveProperty(VOICE_OWNER);
  expect(await t.voice.composerAction()).toMatchObject({ id: "dictate" });
});

it("never approves a key the person didn't choose for the plugin", async () => {
  const t = await setup(config => {
    config.setPluginOverride(VOICE_OWNER, true);
    config.setPluginConfiguration(VOICE_OWNER, { provider: "cohere", apiKey: "{{speech.api_key}}" });
  });
  await t.addKey(); // In the Vault, but never approved for Voice.
  await t.voice.migrateKey();
  expect((await t.slots.metadata(VOICE_TRANSCRIPTION_SLOT)).status).toBe("unselected");
  expect(t.config.snapshot().value.plugins.configurations).not.toHaveProperty(VOICE_OWNER);
});

it("speaks only once the local voice is chosen, and offers the choice first", async () => {
  const t = await setup();
  expect(t.voice.speechOutputs()).toEqual([]);
  expect(t.voice.speechOutputs(true)).toMatchObject([{ plugin: VOICE_OWNER, id: "voice", setup: { setting: "localVoice" } }]);
  await expect(t.voice.speak("hello", new AbortController().signal)).rejects.toThrow(/Local voice is off/);
  t.set({ localVoice: false });
  expect(t.voice.speechOutputs(true)).toEqual([]);
  t.set({ localVoice: true });
  expect(t.voice.speechOutputs()).toMatchObject([{ id: "voice", label: "Local voice" }]);
});

it("applies vocabulary locally on word boundaries", () => {
  expect(applyHints("ask pro me about prome", [{ text: "Promi", soundsLike: ["pro me"] }])).toBe("ask Promi about prome");
});

it("requires a separate approved Hugging Face selection for the four pinned model files", async () => {
  const t = await setup();
  t.set({ provider: "cohere", localDictation: true });
  await t.choose();
  const slot = await t.slots.metadata(VOXNEXUS_DOWNLOAD_SLOT);
  expect(slot.status).toBe("unselected");
  expect(slot.targets).toHaveLength(4);
  for (const target of slot.targets) {
    expect(target.endpoint).toMatch(/^https:\/\/huggingface\.co\/voxnexusai\/VoxNexus-ASR-en-24M-v1\/(raw|resolve)\/[a-f0-9]{40}\/offline-int8\//);
    expect(target.methods).toEqual(["GET"]);
  }
  await expect(t.voice.importVoxNexus({ context: slot.context, configRevision: slot.configRevision! }, new AbortController().signal))
    .rejects.toThrow(/Vault/);
  expect(t.voice.voxNexusProgress()).toBeNull();
  expect(await t.voice.composerAction()).toBeUndefined();
});

it("limits a gated download to approved files, strips authorization on storage hops and fails closed on revocation", async () => {
  const t = await setup();
  const slot = "voice:test-download";
  const calls: { host: string; auth: boolean }[] = [];
  const synthetic = "hf_" + randomBytes(20).toString("hex");
  const cdn = "https://us.aws.cdn.hf.co/file";
  let location = cdn, status = 302, size = 3;
  const download = huggingFaceDownload(t.slots, t.vault, {
    slot, title: "Fixture", repository: "example/model", revision: "b".repeat(40),
    files: [{ path: "model.onnx", bytes: 3 }, { path: "tokens.txt", bytes: 2, raw: true }],
  }, async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    expect(request.redirect).toBe("manual");
    const auth = request.headers.has("authorization");
    calls.push({ host: url.hostname, auth });
    if (url.hostname === "huggingface.co") {
      expect(request.headers.get("authorization") === "Bearer " + synthetic).toBe(true);
      if (url.pathname.endsWith("tokens.txt")) return new Response("de");
      return new Response("not displayed", { status, headers: { location } });
    }
    return new Response("abcd".slice(0, size));
  });
  const entry = await t.vault.create({ key: HUGGING_FACE_KEY, value: synthetic, expectedRevision: (await t.vault.status()).revision });
  const initial = await t.slots.metadata(slot);
  const selected = await t.slots.select(slot, { action: "select", expectedConfigRevision: initial.configRevision!, context: initial.context,
    selection: { reference: "{{huggingface.api_key}}", entryId: entry.id, revision: (await t.vault.status()).revision },
    targets: initial.targets.map(({ consumer, endpoint }) => ({ consumer, endpoint })) });
  const approval = { context: selected.context, configRevision: selected.configRevision! };
  const run = (progress: (size: number) => void = () => {}) => download(approval, new AbortController().signal, progress);
  const bytes: number[] = [];
  expect((await run(n => bytes.push(n))).toString()).toBe("abcde");
  expect(bytes).toEqual([3, 5]);
  expect(calls).toEqual([{ host: "huggingface.co", auth: true }, { host: "us.aws.cdn.hf.co", auth: false }, { host: "huggingface.co", auth: true }]);
  calls.length = 0;
  for (location of ["https://example.org", "http://us.aws.cdn.hf.co", cdn + "?echo=" + synthetic]) await expect(run()).rejects.toThrow(/^Could not download/);
  expect(calls).toHaveLength(3);
  status = 403;
  await expect(run()).rejects.toThrow(/Accept the model terms/);
  status = 302; location = cdn;
  for (size of [2, 4]) await expect(run()).rejects.toThrow(/Could not download/);
  size = 3; calls.length = 0;
  await expect(run(() => t.vault.lock())).rejects.toThrow();
  expect(calls).toHaveLength(2);
});

it("keeps a cloud approval but never uses it for local dictation or a stale recording", async () => {
  const t = await setup();
  t.set({ provider: "groq", model: "whisper-large-v3" });
  await t.choose();
  expect(await t.voice.composerAction()).toMatchObject({ id: "dictate" });
  const signal = new AbortController().signal;
  const cloud = t.recording();
  t.set({ localDictation: true });
  expect(await t.voice.composerAction()).toBeUndefined(); // No model installed, no cloud fallback.
  expect(t.voice.offersDictation("dictate")).toBe(false);
  await expect(t.voice.transcribe(cloud, signal)).rejects.toThrow(/Settings/);
  const local = { ...t.recording(), action: VOXNEXUS_ACTION };
  await expect(t.voice.importVoxNexus(Buffer.alloc(VOXNEXUS_BYTES), signal)).rejects.toThrow(/encoder.onnx/);
  expect(await t.voice.composerAction()).toBeUndefined();
  t.set({ localDictation: false });
  await expect(t.voice.transcribe(local, signal)).rejects.toThrow(/Settings/);
  await expect(t.voice.importVoxNexus(Buffer.alloc(0), signal)).rejects.toThrow(/Local/);
  expect(t.sent).toHaveLength(0);
  expect(t.config.voice()).toMatchObject({ provider: "groq", model: "whisper-large-v3" });
  expect(await t.voice.composerAction()).toMatchObject({ id: "dictate" });
  expect(await t.voice.transcribe(t.recording(), signal)).toBe("ask Promi");
  expect(t.sent).toHaveLength(1);
});
