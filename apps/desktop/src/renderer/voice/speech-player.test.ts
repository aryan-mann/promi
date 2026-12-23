import { describe, expect, it } from "vitest";

import { decodeSpeechWav, SpeechPlayer, type SpeechClip, type SpeechEvent, type SpeechSink, type SynthesizedClip } from "./speech-player.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const flush = async () => { for (let index = 0; index < 10; index += 1) await Promise.resolve(); };

/** A sink that plays clips back to back like Web Audio, ending each when the test says so. */
class FakeSink implements SpeechSink {
  readonly played: string[] = [];
  readonly queued: Array<{ label: string; end(): void; start(): void }> = [];
  stops = 0;
  play(clip: SpeechClip, onStart: () => void): Promise<void> {
    const label = clip.kind === "text" ? `browser:${clip.text}` : `audio:${String(clip.samples[0])}`;
    this.played.push(label);
    const done = deferred<void>();
    this.queued.push({ label, end: () => done.resolve(), start: onStart });
    if (this.queued.length === 1) onStart();
    return done.promise;
  }
  /** The current clip ends and the next queued one starts at once. */
  endCurrent(): void {
    this.queued.shift()?.end();
    this.queued[0]?.start();
  }
  stop(): void {
    this.stops += 1;
    for (const clip of this.queued.splice(0)) clip.end();
  }
}

function clipFor(text: string): SynthesizedClip {
  return { clip: { kind: "audio", samples: Float32Array.of(text.length), sampleRate: 24_000 }, serverMs: 5 };
}

function setup(options: { browserVoice?: boolean; lookahead?: number; plugin?: boolean } = {}) {
  const sink = new FakeSink();
  const requests: Array<{ text: string; signal: AbortSignal; reply: ReturnType<typeof deferred<SynthesizedClip>> }> = [];
  const events: SpeechEvent[] = [];
  const player = new SpeechPlayer({
    sink,
    browserVoice: options.browserVoice ?? true,
    ...(options.lookahead !== undefined ? { lookahead: options.lookahead } : {}),
    ...(options.plugin === false ? {} : {
      synthesize: (text: string, signal: AbortSignal) => {
        const reply = deferred<SynthesizedClip>();
        requests.push({ text, signal, reply });
        return reply.promise;
      },
    }),
    onEvent: (event) => events.push(event),
  });
  return { sink, requests, events, player };
}

describe("speech player", () => {
  it("plays sentences in order even when later ones are ready first, back to back", async () => {
    const { sink, requests, events, player } = setup();
    player.enqueue("a");
    player.enqueue("bb");
    player.enqueue("ccc");
    expect(requests.map((request) => request.text)).toEqual(["a", "bb", "ccc"]);
    requests[2]?.reply.resolve(clipFor("ccc"));
    requests[1]?.reply.resolve(clipFor("bb"));
    await flush();
    expect(sink.played).toEqual([]);
    requests[0]?.reply.resolve(clipFor("a"));
    await flush();
    // All three are queued in the sink at once, so there is no gap between them.
    expect(sink.played).toEqual(["audio:1", "audio:2", "audio:3"]);
    expect(events.filter((event) => event.type === "started").map((event) => event.type === "started" && event.text)).toEqual(["a"]);
    sink.endCurrent();
    sink.endCurrent();
    sink.endCurrent();
    await flush();
    expect(events.filter((event) => event.type === "started").map((event) => event.type === "started" && event.text)).toEqual(["a", "bb", "ccc"]);
    expect(events.at(-1)).toEqual({ type: "idle" });
    expect(player.active).toBe(false);
  });

  it("synthesizes only a few sentences ahead of what is playing", async () => {
    const { sink, requests, player } = setup({ lookahead: 2 });
    for (const text of ["1", "2", "3", "4", "5"]) player.enqueue(text);
    expect(requests.map((request) => request.text)).toEqual(["1", "2"]);
    requests[0]?.reply.resolve(clipFor("1"));
    await flush();
    // "1" is playing and "2" is still being made, so nothing else starts yet.
    expect(requests).toHaveLength(2);
    requests[1]?.reply.resolve(clipFor("2"));
    await flush();
    expect(requests).toHaveLength(2);
    sink.endCurrent();
    await flush();
    expect(requests.map((request) => request.text)).toEqual(["1", "2", "3"]);
  });

  it("stops at once on interrupt: cancels requests, silences the sink and ignores late replies", async () => {
    const { sink, requests, events, player } = setup();
    player.enqueue("one");
    player.enqueue("two");
    requests[0]?.reply.resolve(clipFor("one"));
    await flush();
    expect(sink.played).toEqual(["audio:3"]);
    player.stop();
    expect(requests[1]?.signal.aborted).toBe(true);
    expect(sink.stops).toBe(1);
    expect(player.active).toBe(false);
    expect(events.at(-1)).toEqual({ type: "stopped" });
    requests[1]?.reply.resolve(clipFor("two"));
    await flush();
    expect(sink.played).toEqual(["audio:3"]);
    // The next reply plays normally.
    player.enqueue("next");
    requests[2]?.reply.resolve(clipFor("next"));
    await flush();
    expect(sink.played).toEqual(["audio:3", "audio:4"]);
  });

  it("switches to the browser voice when the plugin fails, after what is already playing", async () => {
    const { sink, requests, events, player } = setup();
    player.enqueue("one");
    player.enqueue("two");
    player.enqueue("three");
    requests[0]?.reply.resolve(clipFor("one"));
    requests[1]?.reply.reject(new Error("Kokoro voice stopped"));
    await flush();
    expect(events).toContainEqual({ type: "fallback", reason: "Kokoro voice stopped" });
    // "two" waits for the plugin's audio to finish instead of talking over it.
    expect(sink.played).toEqual(["audio:3"]);
    sink.endCurrent();
    await flush();
    expect(sink.played).toEqual(["audio:3", "browser:two"]);
    requests[2]?.reply.resolve(clipFor("three"));
    sink.endCurrent();
    await flush();
    expect(sink.played).toEqual(["audio:3", "browser:two", "audio:5"]);
    // Later sentences go straight to the browser voice until the next interrupt.
    player.enqueue("four");
    expect(requests).toHaveLength(3);
    expect(player.usingBrowserVoice).toBe(true);
  });

  it("uses the browser voice without a plugin, and skips sentences when neither can speak", async () => {
    const browserOnly = setup({ plugin: false });
    browserOnly.player.enqueue("hello");
    await flush();
    expect(browserOnly.sink.played).toEqual(["browser:hello"]);

    const silent = setup({ browserVoice: false });
    silent.player.enqueue("hello");
    silent.requests[0]?.reply.reject(new Error("down"));
    await flush();
    expect(silent.sink.played).toEqual([]);
    expect(silent.events).toContainEqual({ type: "skipped", index: 0, text: "hello" });
    expect(silent.player.active).toBe(false);
  });
});

describe("speech audio", () => {
  function wav(samples: number[], rate = 24_000, channels = 1): ArrayBuffer {
    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(buffer);
    const write = (offset: number, text: string) => { for (let index = 0; index < 4; index += 1) view.setUint8(offset + index, text.charCodeAt(index)); };
    write(0, "RIFF"); view.setUint32(4, 36 + samples.length * 2, true); write(8, "WAVE");
    write(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels, true);
    view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    write(36, "data"); view.setUint32(40, samples.length * 2, true);
    samples.forEach((sample, index) => view.setInt16(44 + index * 2, sample, true));
    return buffer;
  }

  it("reads 16-bit mono WAV at its own rate and refuses anything else", () => {
    const decoded = decodeSpeechWav(wav([0, 16_384, -32_768]));
    expect(decoded.sampleRate).toBe(24_000);
    expect([...decoded.samples]).toEqual([0, 0.5, -1]);
    expect(() => decodeSpeechWav(wav([0, 0], 24_000, 2))).toThrow("can't play");
    expect(() => decodeSpeechWav(new ArrayBuffer(10))).toThrow("didn't return WAV");
  });
});
