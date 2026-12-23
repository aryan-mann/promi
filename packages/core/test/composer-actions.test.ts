import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { DICTATION_SAMPLE_RATE, MAX_DICTATION_BYTES, speechSeconds } from "@promi/protocol";

import { discoverAgentPlugins, readBuiltInContributions } from "../src/core/system/plugins/manifest.js";
import { acceptsFile, actionResultText, checkComposerActionAccess, clearComposerActionFiles, composerActionResult, parseDictationWav, runComposerAction, safeFileName, writeComposerActionFile } from "../src/core/system/contributions/composer-actions.js";
import { ComposerSendAccess } from "../src/core/system/contributions/composer-send-access.js";
import { ProductConfigStore } from "../src/core/config/store.js";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), "prom-composer-action-"));
  roots.push(root);
  return root;
}

function wav(samples: Int16Array, { rate = DICTATION_SAMPLE_RATE, channels = 1, bits = 16 } = {}): Buffer {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((value, index) => data.writeInt16LE(value, index * 2));
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * channels * bits / 8, 28);
  header.writeUInt16LE(channels * bits / 8, 32);
  header.writeUInt16LE(bits, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

function seconds(value: number, sample: (index: number) => number): Int16Array {
  return Int16Array.from({ length: Math.round(value * DICTATION_SAMPLE_RATE) }, (_, index) => Math.round(sample(index)));
}

// Deterministic noise, so the speech gate is tested on the same signal every run.
function noise(seed = 1): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 1_073_741_824 - 1;
  };
}

describe("dictation recordings", () => {
  it("reads 16 kHz mono 16-bit WAV and refuses every other shape", () => {
    const parsed = parseDictationWav(wav(seconds(1.5, () => 0)));
    expect(parsed.seconds).toBe(1.5);
    expect(parsed.samples).toHaveLength(24_000);
    expect(() => parseDictationWav(wav(seconds(1, () => 0), { rate: 48_000 }))).toThrow(/16 kHz mono/);
    expect(() => parseDictationWav(wav(seconds(1, () => 0), { channels: 2 }))).toThrow(/16 kHz mono/);
    expect(() => parseDictationWav(Buffer.from("OggS not a wav file at all, but long enough to have a header"))).toThrow(/could not be read/);
    expect(() => parseDictationWav(Buffer.alloc(MAX_DICTATION_BYTES + 1))).toThrow(/up to 5 minutes/);
  });

  it("skips extra chunks before the audio", () => {
    const plain = wav(seconds(0.5, () => 100));
    const list = Buffer.concat([Buffer.from("LIST", "ascii"), Buffer.from([3, 0, 0, 0]), Buffer.from("abc\0", "ascii")]);
    const withList = Buffer.concat([plain.subarray(0, 36), list, plain.subarray(36)]);
    expect(parseDictationWav(withList).samples).toHaveLength(8_000);
  });

  it("finds speech in syllable-like bursts but not in silence, steady noise or a tone", () => {
    const random = noise();
    const silence = seconds(3, () => 0);
    const fan = seconds(3, () => random() * 3_000);
    const tone = seconds(3, (index) => 8_000 * Math.sin((2 * Math.PI * 440 * index) / DICTATION_SAMPLE_RATE));
    // Roughly four syllables a second over quiet room noise.
    const talk = seconds(3, (index) => {
      const envelope = Math.max(0, Math.sin((2 * Math.PI * 4 * index) / DICTATION_SAMPLE_RATE));
      return random() * (40 + 9_000 * envelope ** 2);
    });
    // Browser noise suppression settling: loud noise fading by 20 dB over two seconds.
    const settling = seconds(3, (index) => random() * 9_000 * 10 ** (-Math.min(1, index / (2 * DICTATION_SAMPLE_RATE))));
    expect(speechSeconds(silence)).toBe(0);
    expect(speechSeconds(fan)).toBeLessThan(0.1);
    // A stronger settle as recording starts: loud room noise cut by 30 dB within half a second.
    const clamp = seconds(3, (index) => random() * 9_000 * 10 ** (-1.5 * Math.min(1, index / (0.5 * DICTATION_SAMPLE_RATE))));
    expect(speechSeconds(settling)).toBeLessThan(0.1);
    expect(speechSeconds(clamp)).toBeLessThan(0.1);
    expect(speechSeconds(tone)).toBeLessThan(0.1);
    expect(speechSeconds(talk)).toBeGreaterThan(1);
  });

  it("keeps an input on disk only until it is disposed, under its own safe name", () => {
    const directory = join(scratch(), "cache", "composer-actions");
    const file = writeComposerActionFile(directory, "../../notes.csv", Buffer.from("a,b"));
    expect(file.path.endsWith("/notes.csv")).toBe(true);
    expect(statSync(file.path).mode & 0o777).toBe(0o600);
    file.dispose();
    expect(readdirSync(directory)).toEqual([]);
    mkdirSync(join(directory, "left-behind"));
    writeFileSync(join(directory, "left-behind", "recording.wav"), "x");
    clearComposerActionFiles(directory);
    expect(readdirSync(directory)).toEqual([]);
    clearComposerActionFiles(join(directory, "missing"));
    expect(safeFileName("..")).toBe("file");
    expect(safeFileName("a\\b:c?.txt")).toBe("b_c_.txt");
  });

  it("matches picked files against an accept list", () => {
    expect(acceptsFile(undefined, "x.bin", "")).toBe(true);
    expect(acceptsFile(["image/*"], "a.png", "image/png")).toBe(true);
    expect(acceptsFile([".csv", "application/pdf"], "Data.CSV", "text/csv")).toBe(true);
    expect(acceptsFile([".csv", "application/pdf"], "a.txt", "text/plain")).toBe(false);
  });

  it("reads a tool's structured text first, then its text content", () => {
    expect(actionResultText({ structuredContent: { text: " Hello. " }, content: [{ type: "text", text: "ignored" }] })).toBe("Hello.");
    expect(actionResultText({ content: [{ type: "text", text: " Hi" }, { type: "image" }, { type: "text", text: " there " }] })).toBe("Hi there");
    expect(actionResultText({})).toBe("");
  });
});

describe("running composer actions", () => {
  const random = noise(7);
  const talk = () => wav(seconds(2, (index) => {
    const envelope = Math.max(0, Math.sin((2 * Math.PI * 4 * index) / DICTATION_SAMPLE_RATE));
    return random() * (40 + 9_000 * envelope ** 2);
  }));
  const dictation = { language: "en", vocabulary: [{ text: "Supercomb", soundsLike: ["super comb"] }] };
  const draft = { text: "Hi there", selectionStart: 3, selectionEnd: 8 };
  const dictate = { id: "dictate", label: "Dictate", input: "audio", result: "insert", pluginName: "Speech" } as const;
  const audio = (bytes: Buffer) => ({ draft, input: { kind: "audio" as const, data: bytes.toString("base64") } });

  it("never sends silence or a tap", async () => {
    const run = vi.fn(async () => "Thank you.");
    const options = { action: dictate, dictation, directory: join(scratch(), "d"), signal: new AbortController().signal, run };
    expect(await runComposerAction({ ...options, request: audio(wav(seconds(3, () => 0))) })).toEqual({ status: "silent" });
    expect(await runComposerAction({ ...options, request: audio(wav(seconds(0.2, () => random() * 9_000))) })).toEqual({ status: "silent" });
    expect(run).not.toHaveBeenCalled();
  });

  it("passes the recording, language, vocabulary and draft, then removes the file", async () => {
    const directory = join(scratch(), "d");
    let seen: { path: string; language: string; exists: boolean } | undefined;
    const result = await runComposerAction({
      action: { ...dictate, languages: ["fr", "de"] }, request: audio(talk()), dictation, directory, signal: new AbortController().signal,
      run: async (params) => {
        expect(params.action).toBe("dictate");
        expect(params.draft).toEqual(draft);
        if (params.input.kind !== "audio") throw new Error("expected audio");
        seen = { path: params.input.path, language: params.input.language, exists: statSync(params.input.path).isFile() };
        expect(params.input.hints).toEqual(dictation.vocabulary);
        expect(params.input.seconds).toBe(2);
        return "  Bonjour.  ";
      },
    });
    expect(result).toEqual({ status: "done", text: "Bonjour.", result: "insert" });
    expect(seen).toMatchObject({ language: "fr", exists: true });
    expect(readdirSync(directory)).toEqual([]);
  });

  it("passes no input, the selection, or a picked file, and returns the action's result kind", async () => {
    const directory = join(scratch(), "d");
    const base = { dictation, directory, signal: new AbortController().signal };
    expect(await runComposerAction({ ...base, action: { ...dictate, id: "stamp", input: "none" }, request: { draft, input: { kind: "none" } },
      run: async (params) => JSON.stringify(params.input) })).toEqual({ status: "done", text: "{\"kind\":\"none\"}", result: "insert" });
    expect(await runComposerAction({ ...base, action: { ...dictate, input: "selection", result: "replace" }, request: { draft, input: { kind: "selection", text: "there" } },
      run: async (params) => params.input.kind === "selection" ? params.input.text.toUpperCase() : "" })).toEqual({ status: "done", text: "THERE", result: "replace" });
    let size = 0;
    expect(await runComposerAction({ ...base, action: { ...dictate, input: "file", result: "send", accept: [".csv"] },
      request: { draft, input: { kind: "file", name: "data.csv", mimeType: "text/csv", data: Buffer.from("a,b\n1,2").toString("base64") } },
      run: async (params) => { if (params.input.kind === "file") size = params.input.size; return "Two columns."; } })).toEqual({ status: "done", text: "Two columns.", result: "send" });
    expect(size).toBe(7);
    expect(readdirSync(directory)).toEqual([]);
  });

  it("refuses input that doesn't fit the action", async () => {
    const run = vi.fn(async () => "x");
    const base = { dictation, directory: join(scratch(), "d"), signal: new AbortController().signal, run };
    await expect(runComposerAction({ ...base, action: dictate, request: { draft, input: { kind: "none" } } })).rejects.toThrow(/expects a audio/);
    await expect(runComposerAction({ ...base, action: { ...dictate, input: "image" },
      request: { draft, input: { kind: "image", name: "x.svg", mimeType: "image/svg+xml", data: "PHN2Zz4=" } } })).rejects.toThrow(/PNG, JPEG/);
    await expect(runComposerAction({ ...base, action: { ...dictate, input: "file", accept: [".csv"] },
      request: { draft, input: { kind: "file", name: "x.txt", mimeType: "text/plain", data: "eA==" } } })).rejects.toThrow(/doesn't take that kind of file/);
    expect(run).not.toHaveBeenCalled();
  });

  it("reports a tool that takes too long and still removes the file", async () => {
    const directory = join(scratch(), "d");
    await expect(runComposerAction({
      action: { ...dictate, pluginName: "Slow" }, request: audio(talk()), dictation, directory, signal: new AbortController().signal, timeoutMs: 20,
      run: (_params, signal) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason))),
    })).rejects.toThrow("Slow took too long to answer. Try again.");
    expect(readdirSync(directory)).toEqual([]);
  });

  it("passes on a tool's own error and treats empty speech as silence", async () => {
    const options = { action: dictate, request: audio(talk()), dictation, directory: join(scratch(), "d"), signal: new AbortController().signal };
    await expect(runComposerAction({ ...options, run: async () => { throw new Error("Dictation needs an API key."); } })).rejects.toThrow("Dictation needs an API key.");
    expect(await runComposerAction({ ...options, run: async () => "  " })).toEqual({ status: "silent" });
  });
});

describe("voice mode", () => {
  const dictate = { label: "Dictate", input: "audio", result: "insert", pluginName: "Speech" } as const;
  it("uses only audio actions, needs the plugin's send approval, and always sends", () => {
    expect(() => checkComposerActionAccess(dictate, { voice: true }, false)).toThrow("Allow Speech to send messages before using voice mode.");
    expect(() => checkComposerActionAccess(dictate, { voice: true }, true)).not.toThrow();
    expect(() => checkComposerActionAccess({ ...dictate, input: "none" }, { voice: true }, true)).toThrow("Dictate doesn't listen, so voice mode can't use it.");
    // Ordinary dictation into the composer needs no approval; a send action does.
    expect(() => checkComposerActionAccess(dictate, {}, false)).not.toThrow();
    expect(() => checkComposerActionAccess({ ...dictate, result: "send" }, {}, false)).toThrow("before using Dictate");
    expect(composerActionResult({ voice: true }, { status: "done", text: "hi", result: "insert" })).toEqual({ status: "done", text: "hi", result: "send" });
    expect(composerActionResult({}, { status: "done", text: "hi", result: "insert" })).toEqual({ status: "done", text: "hi", result: "insert" });
    expect(composerActionResult({ voice: true }, { status: "silent" })).toEqual({ status: "silent" });
  });
});

describe("composer send approvals", () => {
  it("are granted per plugin, revocable, and fail closed when the store is unreadable", () => {
    const file = join(scratch(), "composer-send-approvals.json");
    const access = new ComposerSendAccess(file, () => Date.parse("2026-10-23T00:00:00Z"));
    expect(access.allowed("talk")).toBe(false);
    access.allow("talk");
    access.allow("talk");
    expect(access.approvals()).toEqual([{ plugin: "talk", approvedAt: "2026-10-23T00:00:00.000Z" }]);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    access.revoke("talk");
    expect(access.allowed("talk")).toBe(false);
    writeFileSync(file, "{\"version\":2}");
    expect(access.allowed("talk")).toBe(false);
    expect(() => access.allow("talk")).toThrow();
  });
});

describe("composerAction contributions", () => {
  function fixture() {
    const root = scratch();
    const discovery = join(root, "addons");
    mkdirSync(discovery);
    const add = (name: string, contributions: unknown[], extra: Record<string, unknown> = {}) => {
      const path = join(discovery, name);
      mkdirSync(path, { recursive: true });
      writeFileSync(join(path, "plugin.json"), JSON.stringify({
        $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
        name,
        extensions: { "com.promi": { defaultEnabled: true, contributions, ...extra } },
      }));
    };
    return { root, discovery, add };
  }
  const dictate = { kind: "composerAction", id: "dictate", label: "Dictate", icon: "mic", input: "audio", tool: "speech_transcribe", result: "insert", languages: ["en", "fr", "en"] };

  it("are read apart from pages, and unknown or invalid ones are skipped with a problem", () => {
    const f = fixture();
    f.add("speaker", [dictate, { kind: "composerAction", id: "stamp", label: "Stamp", input: "none", tool: "stamp", result: "insert", languages: ["en"] }]);
    f.add("broken", [
      { ...dictate, tool: "bad tool name" },
      { ...dictate, id: "video", input: "video" },
      { ...dictate, id: "shout", result: "shout" },
      { ...dictate, id: "panel", page: "./page.html" },
      { ...dictate, id: "ok" },
    ]);
    const diagnostics: string[] = [];
    const plugins = discoverAgentPlugins([f.discovery], { onDiagnostic: (message) => diagnostics.push(message) });
    const speaker = plugins.find((plugin) => plugin.definition.id === "speaker");
    expect(speaker?.contributions).toEqual([]);
    expect(speaker?.composerActions).toEqual([
      { id: "dictate", label: "Dictate", icon: "mic", input: "audio", tool: "speech_transcribe", result: "insert", languages: ["en", "fr"] },
      { id: "stamp", label: "Stamp", input: "none", tool: "stamp", result: "insert" },
    ]);
    expect(plugins.find((plugin) => plugin.definition.id === "broken")?.composerActions.map(({ id }) => id)).toEqual(["ok"]);
    const broken = diagnostics.filter((message) => message.includes("broken"));
    expect(broken.some((message) => message.includes('unknown input "video" (Promi supports none, audio, file, image, selection)'))).toBe(true);
    expect(broken.some((message) => message.includes('unknown result "shout" (Promi supports insert, replace, send)'))).toBe(true);
    expect(broken.some((message) => message.includes("page actions are not supported yet"))).toBe(true);
    expect(broken.some((message) => message.includes("invalid composerAction contribution 1"))).toBe(true);
    expect(diagnostics.some((message) => message.includes("stamp ignores languages"))).toBe(true);
  });



  describe("built-in Voice mode speech output", () => {


    it("only lets built-in plugins contribute composer actions and speech outputs", () => {
      const diagnostics: string[] = [];
      const read = readBuiltInContributions("x", [
        { kind: "fileViewer", id: "v" },
        { kind: "speechOutput", id: "voice", label: "Voice", tool: "x_speak" },
      ], undefined, (message) => diagnostics.push(message));
      expect(diagnostics).toEqual(["Built-in plugin x ignores contribution 1: built-in plugins may only contribute composerAction or speechOutput"]);
      expect(read).toEqual({ composerActions: [], speechOutputs: [{ id: "voice", label: "Voice", tool: "x_speak" }] });
    });
  });
});

describe("dictation settings", () => {
  it("default to English with no vocabulary and keep one entry per spelling", () => {
    const root = scratch();
    const paths = createAppPaths({ home: root, env: { PROMI_PROFILE_HOME: join(root, "profile") } });
    for (const directory of requiredDirectories(paths)) mkdirSync(directory, { recursive: true });
    const config = new ProductConfigStore(paths, { env: {}, resolveGithubToken: () => undefined });
    try {
      expect(config.dictation()).toEqual({ language: "en", vocabulary: [] });
      config.update({ dictation: { language: "fr", vocabulary: [{ text: "Promi", soundsLike: ["promie"] }, { text: "promi", soundsLike: [] }] } });
      expect(config.dictation()).toEqual({ language: "fr", vocabulary: [{ text: "Promi", soundsLike: ["promie"] }] });
      config.update({ dictation: { language: "en" } });
      expect(config.dictation().vocabulary).toHaveLength(1);
      expect(() => config.update({ dictation: { language: "english" } })).toThrow();
      expect(() => config.update({ dictation: {} })).toThrow();
    } finally { config.close(); }
  });
});
