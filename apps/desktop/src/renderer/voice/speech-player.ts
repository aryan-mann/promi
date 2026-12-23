/**
 * Plays voice mode's sentences in order, as soon as each is ready. Up to `lookahead` sentences are
 * synthesized ahead of what is playing, so the next clip is usually ready before the current one
 * ends and plays without a gap. When the plugin's voice fails, the rest is spoken with the
 * browser's voice. `stop()` drops everything at once, for interrupts.
 */

export type SpeechClip =
  | { readonly kind: "audio"; readonly samples: Float32Array; readonly sampleRate: number }
  | { readonly kind: "text"; readonly text: string };

/** Where clips play. `play` queues a clip after those already queued and resolves when it ends. */
export interface SpeechSink {
  play(clip: SpeechClip, onStart: () => void): Promise<void>;
  /** Silence everything queued or playing; their `play` promises resolve. */
  stop(): void;
}

export type SpeechVoice = "plugin" | "browser";

export type SpeechEvent =
  | { readonly type: "synthesized"; readonly index: number; readonly text: string; readonly voice: SpeechVoice; readonly ms: number; readonly serverMs?: number }
  | { readonly type: "started"; readonly index: number; readonly text: string; readonly voice: SpeechVoice; readonly waitedMs: number }
  | { readonly type: "ended"; readonly index: number }
  | { readonly type: "fallback"; readonly reason: string }
  | { readonly type: "skipped"; readonly index: number; readonly text: string }
  | { readonly type: "idle" }
  | { readonly type: "stopped" };

export interface SynthesizedClip {
  readonly clip: SpeechClip;
  /** How long the server spent, when it says. */
  readonly serverMs?: number;
}

export interface SpeechPlayerOptions {
  readonly sink: SpeechSink;
  /** The plugin's voice; without one, sentences go straight to the browser voice. */
  readonly synthesize?: (text: string, signal: AbortSignal) => Promise<SynthesizedClip>;
  /** Whether the browser can speak, for the fallback. */
  readonly browserVoice: boolean;
  /** Sentences synthesized but not finished playing. */
  readonly lookahead?: number;
  readonly now?: () => number;
  readonly onEvent?: (event: SpeechEvent) => void;
}

interface Item {
  readonly index: number;
  readonly text: string;
  readonly queuedAt: number;
  readonly controller: AbortController;
  clip?: Promise<{ clip: SpeechClip; voice: SpeechVoice } | undefined>;
}

export class SpeechPlayer {
  private queue: Item[] = [];
  private playing = 0;
  private next = 0;
  private generation = 0;
  private scheduling = false;
  private useBrowser = false;
  private lastKind: SpeechClip["kind"] | undefined;
  private lastEnded: Promise<void> = Promise.resolve();
  private readonly lookahead: number;
  private readonly now: () => number;

  constructor(private readonly options: SpeechPlayerOptions) {
    this.lookahead = Math.max(1, options.lookahead ?? 3);
    this.now = options.now ?? (() => performance.now());
  }

  /** Whether anything is waiting to be said or still playing. */
  get active(): boolean {
    return this.queue.length > 0 || this.playing > 0;
  }

  /** Whether the plugin's voice failed and the browser voice is speaking instead. */
  get usingBrowserVoice(): boolean {
    return this.useBrowser || !this.options.synthesize;
  }

  /** Say this sentence after everything already queued. */
  enqueue(text: string): void {
    this.queue.push({ index: this.next, text, queuedAt: this.now(), controller: new AbortController() });
    this.next += 1;
    this.pump();
  }

  /** Stop speaking now and forget what was queued. The plugin's voice is tried again next time. */
  stop(): void {
    const hadWork = this.active;
    this.generation += 1;
    for (const item of this.queue) item.controller.abort();
    this.queue = [];
    this.playing = 0;
    this.scheduling = false;
    this.lastKind = undefined;
    this.lastEnded = Promise.resolve();
    this.useBrowser = false;
    this.options.sink.stop();
    if (hadWork) this.emit({ type: "stopped" });
  }

  private emit(event: SpeechEvent): void {
    this.options.onEvent?.(event);
  }

  private pump(): void {
    let started = this.playing;
    for (const item of this.queue) {
      if (item.clip) { started += 1; continue; }
      if (started >= this.lookahead) break;
      item.clip = this.synthesize(item);
      started += 1;
    }
    if (!this.scheduling && this.queue.length > 0) {
      this.scheduling = true;
      void this.schedule(this.generation);
    }
  }

  private async synthesize(item: Item): Promise<{ clip: SpeechClip; voice: SpeechVoice } | undefined> {
    const started = this.now();
    const { synthesize } = this.options;
    if (synthesize && !this.useBrowser) {
      try {
        const result = await synthesize(item.text, item.controller.signal);
        this.emit({ type: "synthesized", index: item.index, text: item.text, voice: "plugin", ms: this.now() - started, ...(result.serverMs !== undefined ? { serverMs: result.serverMs } : {}) });
        return { clip: result.clip, voice: "plugin" };
      } catch (error) {
        if (item.controller.signal.aborted) return undefined;
        if (!this.useBrowser) {
          this.useBrowser = true;
          this.emit({ type: "fallback", reason: error instanceof Error ? error.message : String(error) });
        }
      }
    }
    if (!this.options.browserVoice) return undefined;
    this.emit({ type: "synthesized", index: item.index, text: item.text, voice: "browser", ms: 0 });
    return { clip: { kind: "text", text: item.text }, voice: "browser" };
  }

  private async schedule(generation: number): Promise<void> {
    while (generation === this.generation && this.queue.length > 0) {
      const item = this.queue[0];
      // Not started yet: too much is already ahead. `pump` schedules again when a clip ends.
      if (!item?.clip) break;
      const ready = await item.clip;
      if (generation !== this.generation) return;
      this.queue.shift();
      if (!ready) {
        this.emit({ type: "skipped", index: item.index, text: item.text });
        this.pump();
        this.settle();
        continue;
      }
      // Audio clips queue back to back; a switch of voice waits for the other kind to finish.
      if (this.lastKind !== undefined && this.lastKind !== ready.clip.kind) {
        await this.lastEnded;
        if (generation !== this.generation) return;
      }
      this.playing += 1;
      this.lastKind = ready.clip.kind;
      const ended = this.options.sink.play(ready.clip, () => {
        if (generation === this.generation) {
          this.emit({ type: "started", index: item.index, text: item.text, voice: ready.voice, waitedMs: this.now() - item.queuedAt });
        }
      });
      this.lastEnded = ended;
      void ended.then(() => {
        if (generation !== this.generation) return;
        this.playing -= 1;
        this.emit({ type: "ended", index: item.index });
        this.pump();
        this.settle();
      });
      this.pump();
    }
    if (generation === this.generation) this.scheduling = false;
  }

  private settle(): void {
    if (!this.active) {
      this.lastKind = undefined;
      this.emit({ type: "idle" });
    }
  }
}

/** Reads the WAV voice outputs return (16-bit PCM mono) into samples for Web Audio. */
export function decodeSpeechWav(bytes: ArrayBuffer): { samples: Float32Array; sampleRate: number } {
  const view = new DataView(bytes);
  const text = (offset: number) => String.fromCharCode(view.getUint8(offset), view.getUint8(offset + 1), view.getUint8(offset + 2), view.getUint8(offset + 3));
  if (bytes.byteLength < 44 || text(0) !== "RIFF" || text(8) !== "WAVE") throw new Error("The voice didn't return WAV audio");
  let offset = 12;
  let rate = 0;
  let pcm16Mono = false;
  while (offset + 8 <= bytes.byteLength) {
    const id = text(offset);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === "fmt " && size >= 16) {
      pcm16Mono = view.getUint16(body, true) === 1 && view.getUint16(body + 2, true) === 1 && view.getUint16(body + 14, true) === 16;
      rate = view.getUint32(body + 4, true);
    } else if (id === "data") {
      if (!pcm16Mono || rate <= 0) throw new Error("The voice returned audio Promi can't play");
      const length = Math.floor(Math.min(size, bytes.byteLength - body) / 2);
      const samples = new Float32Array(length);
      for (let index = 0; index < length; index += 1) samples[index] = view.getInt16(body + index * 2, true) / 32_768;
      return { samples, sampleRate: rate };
    }
    offset = body + size + (size % 2);
  }
  throw new Error("The voice returned no audio");
}
