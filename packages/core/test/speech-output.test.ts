import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { speechOutputsSchema, speechRequestSchema } from "@promi/protocol";

import { discoverAgentPlugins } from "../src/core/system/plugins/manifest.js";
import { ProductConfigStore } from "../src/core/config/store.js";
import { parseSpeechWav, runSpeechOutput } from "../src/core/system/contributions/speech-output.js";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), "prom-speech-"));
  roots.push(root);
  return root;
}

function wav(seconds: number, { rate = 24_000, channels = 1, bits = 16, encoding = 1 } = {}): Buffer {
  const data = Buffer.alloc(Math.round(seconds * rate) * channels * (bits / 8));
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(encoding, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * channels * bits / 8, 28);
  header.writeUInt16LE(channels * bits / 8, 32);
  header.writeUInt16LE(bits, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

const output = { label: "Kokoro", pluginName: "Kokoro voice" };
const audio = (bytes: Buffer) => ({ content: [], structuredContent: { audio: { mimeType: "audio/wav", data: bytes.toString("base64") } } });

describe("speech audio", () => {
  it("accepts 16-bit mono WAV at 8–48 kHz up to a minute, and nothing else", () => {
    expect(parseSpeechWav(wav(1.5), "Kokoro")).toEqual({ sampleRate: 24_000, seconds: 1.5 });
    expect(parseSpeechWav(wav(1, { rate: 8_000 }), "Kokoro").sampleRate).toBe(8_000);
    expect(parseSpeechWav(wav(1, { rate: 48_000 }), "Kokoro").sampleRate).toBe(48_000);
    expect(() => parseSpeechWav(wav(1, { rate: 96_000 }), "Kokoro")).toThrow("Promi couldn't play Kokoro: it isn't 16-bit mono WAV at 8–48 kHz. Update the plugin.");
    expect(() => parseSpeechWav(wav(1, { channels: 2 }), "Kokoro")).toThrow(/16-bit mono/);
    expect(() => parseSpeechWav(wav(1, { bits: 8 }), "Kokoro")).toThrow(/16-bit mono/);
    expect(() => parseSpeechWav(wav(1, { encoding: 3, bits: 32 }), "Kokoro")).toThrow(/16-bit mono/);
    expect(() => parseSpeechWav(wav(61, { rate: 8_000 }), "Kokoro")).toThrow(/too long/);
    expect(() => parseSpeechWav(Buffer.from("ID3 an mp3 file, long enough to look like it has a header"), "Kokoro")).toThrow(/isn't WAV/);
    expect(() => parseSpeechWav(wav(1).subarray(0, 36), "Kokoro")).toThrow(/isn't WAV/);
  });

  it("returns the tool's WAV for a sentence, and only gets ready for empty text", async () => {
    const seen: string[] = [];
    const spoken = await runSpeechOutput({ output, text: "  Hello there.  ", signal: new AbortController().signal,
      run: async (params) => { seen.push(params.text); return audio(wav(0.5)); } });
    expect(spoken).toMatchObject({ status: "audio", seconds: 0.5 });
    expect(spoken.status === "audio" && spoken.wav.subarray(0, 4).toString("ascii")).toBe("RIFF");
    expect(await runSpeechOutput({ output, text: "  ", signal: new AbortController().signal,
      run: async (params) => { seen.push(params.text); return { content: [{ type: "text", text: "ready" }] }; } })).toEqual({ status: "ready" });
    expect(seen).toEqual(["Hello there.", ""]);
  });

  it("explains a tool that fails, returns no audio, or takes too long, and passes on cancellation", async () => {
    const signal = new AbortController().signal;
    await expect(runSpeechOutput({ output, text: "Hi.", signal, run: async () => ({ isError: true, content: [{ type: "text", text: "Kokoro voice needs uv" }] }) }))
      .rejects.toThrow("Kokoro voice needs uv");
    await expect(runSpeechOutput({ output, text: "Hi.", signal, run: async () => ({ content: [{ type: "text", text: "said it" }] }) }))
      .rejects.toThrow("Promi couldn't play Kokoro: it returned no audio/wav. Update the plugin.");
    await expect(runSpeechOutput({ output, text: "Hi.", signal, run: async () => ({ content: [], structuredContent: { audio: { mimeType: "audio/mpeg", data: "AAAA" } } }) }))
      .rejects.toThrow(/no audio\/wav/);
    const hang = (_params: unknown, inner: AbortSignal) => new Promise<never>((_resolve, reject) => inner.addEventListener("abort", () => reject(inner.reason)));
    await expect(runSpeechOutput({ output, text: "Hi.", signal, timeoutMs: 20, run: hang })).rejects.toThrow("Kokoro voice took too long to speak. Try again.");
    const controller = new AbortController();
    const cancelled = runSpeechOutput({ output, text: "Hi.", signal: controller.signal, run: hang });
    controller.abort(new Error("interrupted"));
    await expect(cancelled).rejects.toThrow("interrupted");
  });

  it("limits each request to one sentence-sized text", () => {
    expect(speechRequestSchema.safeParse({ text: "x".repeat(1000) }).success).toBe(true);
    expect(speechRequestSchema.safeParse({ text: "x".repeat(1001) }).success).toBe(false);
    expect(speechRequestSchema.safeParse({ text: "hi", voice: "af_heart" }).success).toBe(false);
  });
});

describe("speechOutput contributions", () => {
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
  const kokoro = { kind: "speechOutput", id: "kokoro", label: "Kokoro", description: "Local speech", tool: "kokoro_voice_speak" };

  it("are read apart from pages and composer actions, and invalid ones are skipped with a problem", () => {
    const f = fixture();
    f.add("speaker", [kokoro]);
    f.add("broken", [
      { ...kokoro, tool: "bad tool name" },
      { ...kokoro, id: "loud", volume: 11 },
      { ...kokoro, id: "Bad Id" },
      { ...kokoro, id: "ok" },
    ]);
    const diagnostics: string[] = [];
    const plugins = discoverAgentPlugins([f.discovery], { onDiagnostic: (message) => diagnostics.push(message) });
    const speaker = plugins.find((plugin) => plugin.definition.id === "speaker");
    expect(speaker?.contributions).toEqual([]);
    expect(speaker?.composerActions).toEqual([]);
    expect(speaker?.speechOutputs).toEqual([{ id: "kokoro", label: "Kokoro", description: "Local speech", tool: "kokoro_voice_speak" }]);
    expect(plugins.find((plugin) => plugin.definition.id === "broken")?.speechOutputs.map(({ id }) => id)).toEqual(["ok"]);
    expect(diagnostics.filter((message) => message.includes("broken") && message.includes("speechOutput"))).toHaveLength(3);
  });

  it("requires a boolean setup gate even when local speech is recommended by default", () => {
    const f = fixture();
    const setup = { title: "Download?", description: "Optional voice download.", confirmLabel: "Download and use" };
    f.add("ungated", [{ ...kokoro, setup }]);
    f.add("default-on", [{ ...kokoro, setup, enabledBy: "speak" }], {
      configuration: { schema: { type: "object", properties: { speak: { type: "boolean", title: "Speak", description: "Offer this voice", default: true } }, required: [], additionalProperties: false } },
    });
    const diagnostics: string[] = [];
    const plugins = discoverAgentPlugins([f.discovery], { onDiagnostic: message => diagnostics.push(message) });
    expect(plugins.find(plugin => plugin.definition.id === "ungated")?.speechOutputs).toEqual([]);
    expect(plugins.find(plugin => plugin.definition.id === "default-on")?.speechOutputs[0]).toMatchObject({ enabledBy: "speak", setup });
    expect(diagnostics.filter(message => message.includes("setup requires"))).toHaveLength(1);
  });


});
