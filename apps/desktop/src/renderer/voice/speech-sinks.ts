import type { SpeechClip, SpeechSink } from "./speech-player.js";

/** A little lead time so the first clip isn't clipped while the audio device wakes. */
const START_LEAD_SECONDS = 0.03;

/**
 * Plays audio clips through one AudioContext, each scheduled exactly where the previous one ends,
 * so consecutive sentences play without gaps. `unlock` must run in a user gesture (the voice mode
 * button or a Space press) for browsers to allow sound.
 */
export class WebAudioSink implements SpeechSink {
  private context: AudioContext | undefined;
  private analyser: AnalyserNode | undefined;
  private samples: Float32Array<ArrayBuffer> | undefined;
  private nextStart = 0;
  private readonly sources = new Set<AudioBufferSourceNode>();
  private readonly timers = new Set<number>();

  static supported(): boolean {
    return typeof window !== "undefined" && typeof window.AudioContext === "function";
  }

  unlock(): void {
    if (!this.context) {
      this.context = new AudioContext({ latencyHint: "interactive" });
      // Every clip passes through one analyser on its way out, for the speaking waveform.
      this.analyser = this.context.createAnalyser();
      this.analyser.fftSize = 1024;
      this.analyser.connect(this.context.destination);
      this.samples = new Float32Array(this.analyser.fftSize);
    }
    if (this.context.state === "suspended") void this.context.resume().catch(() => undefined);
  }

  /** How loud the audio playing right now is, from 0 to 1, on the same scale as the microphone meter. */
  level(): number {
    if (!this.analyser || !this.samples || this.sources.size === 0) return 0;
    this.analyser.getFloatTimeDomainData(this.samples);
    let sum = 0;
    for (const sample of this.samples) sum += sample * sample;
    const rms = Math.sqrt(sum / this.samples.length);
    const decibels = 20 * Math.log10(Math.max(rms, 1e-6));
    return Math.max(0, Math.min(1, (decibels + 60) / 45));
  }

  play(clip: SpeechClip, onStart: () => void): Promise<void> {
    if (clip.kind !== "audio") return Promise.resolve();
    this.unlock();
    const context = this.context;
    if (!context) return Promise.resolve();
    const buffer = context.createBuffer(1, Math.max(1, clip.samples.length), clip.sampleRate);
    buffer.copyToChannel(clip.samples as Float32Array<ArrayBuffer>, 0);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.analyser ?? context.destination);
    const startAt = Math.max(context.currentTime + START_LEAD_SECONDS, this.nextStart);
    this.nextStart = startAt + buffer.duration;
    this.sources.add(source);
    const timer = window.setTimeout(() => { this.timers.delete(timer); onStart(); }, Math.max(0, (startAt - context.currentTime) * 1_000));
    this.timers.add(timer);
    return new Promise((resolve) => {
      source.onended = () => {
        this.sources.delete(source);
        source.disconnect();
        resolve();
      };
      source.start(startAt);
    });
  }

  stop(): void {
    for (const timer of this.timers) window.clearTimeout(timer);
    this.timers.clear();
    for (const source of [...this.sources]) {
      try { source.stop(); } catch { /* Already ended. */ }
    }
    this.nextStart = 0;
  }

  close(): void {
    this.stop();
    void this.context?.close().catch(() => undefined);
    this.context = undefined;
    this.analyser = undefined;
    this.samples = undefined;
  }
}

/** If the browser never starts an utterance (no voices installed), move on instead of waiting forever. */
const UTTERANCE_START_TIMEOUT_MS = 4_000;

/** The browser's own voice, for when no plugin voice works. */
export class BrowserVoiceSink implements SpeechSink {
  private readonly pending = new Set<() => void>();

  static supported(): boolean {
    return typeof window !== "undefined" && "speechSynthesis" in window && typeof window.SpeechSynthesisUtterance === "function";
  }

  play(clip: SpeechClip, onStart: () => void): Promise<void> {
    if (clip.kind !== "text" || !BrowserVoiceSink.supported()) return Promise.resolve();
    const utterance = new SpeechSynthesisUtterance(clip.text);
    const voice = preferredVoice();
    if (voice) utterance.voice = voice;
    utterance.lang = voice?.lang ?? navigator.language;
    return new Promise((resolve) => {
      let timer: number | undefined;
      const done = () => {
        if (timer !== undefined) window.clearTimeout(timer);
        this.pending.delete(done);
        resolve();
      };
      this.pending.add(done);
      utterance.onstart = () => {
        if (timer !== undefined) window.clearTimeout(timer);
        timer = undefined;
        onStart();
      };
      utterance.onend = done;
      utterance.onerror = done;
      timer = window.setTimeout(() => {
        // Only the first queued utterance can be late to start; later ones wait their turn.
        if (window.speechSynthesis.speaking) return;
        done();
      }, UTTERANCE_START_TIMEOUT_MS);
      window.speechSynthesis.speak(utterance);
    });
  }

  stop(): void {
    if (BrowserVoiceSink.supported()) window.speechSynthesis.cancel();
    for (const done of [...this.pending]) done();
  }
}

function preferredVoice(): SpeechSynthesisVoice | undefined {
  const voices = window.speechSynthesis.getVoices();
  const language = navigator.language.toLowerCase();
  const base = language.split("-")[0] ?? "en";
  return voices.find((voice) => voice.lang.toLowerCase() === language && voice.localService)
    ?? voices.find((voice) => voice.lang.toLowerCase().startsWith(base) && voice.localService)
    ?? voices.find((voice) => voice.lang.toLowerCase().startsWith(base))
    ?? voices.find((voice) => voice.default);
}

/** Routes each clip to the sink that can play it. */
export class CombinedSink implements SpeechSink {
  constructor(readonly audio: WebAudioSink, readonly browser: BrowserVoiceSink) {}

  play(clip: SpeechClip, onStart: () => void): Promise<void> {
    return clip.kind === "audio" ? this.audio.play(clip, onStart) : this.browser.play(clip, onStart);
  }

  stop(): void {
    this.audio.stop();
    this.browser.stop();
  }
}
