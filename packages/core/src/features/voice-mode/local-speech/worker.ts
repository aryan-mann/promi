import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

/** One sentence of speech as 16-bit mono PCM. */
export interface SpeechPcm {
  readonly sampleRate: number;
  readonly pcm: Buffer;
}

export interface SpeakRequest {
  readonly text: string;
  readonly voice: string;
  readonly speed: number;
}

export interface WorkerOptions {
  /** The program and arguments that start the Python worker, such as `uv run --script ...`. */
  readonly command: string;
  readonly args: readonly string[];
  readonly env?: NodeJS.ProcessEnv;
  /** Stop the worker after this long without a request, to give its memory back. */
  readonly idleMs?: number;
  /** The first start may install Python packages; later starts take about a second. */
  readonly startTimeoutMs?: number;
  readonly requestTimeoutMs?: number;
  readonly spawn?: typeof spawn;
  readonly log?: (message: string) => void;
}

interface Pending {
  readonly id: number;
  readonly request: SpeakRequest;
  readonly signal: AbortSignal | undefined;
  resolve(value: SpeechPcm): void;
  reject(error: Error): void;
}

/** Restarts allowed within a minute before the worker is given a rest. */
const MAX_CRASHES = 3;
const CRASH_WINDOW_MS = 60_000;
const CRASH_COOLDOWN_MS = 30_000;
const MAX_HEADER_BYTES = 4_096;

/**
 * Keeps one Kokoro worker warm and talks to it one sentence at a time. It starts on first use,
 * restarts after a crash (pausing if it keeps crashing), stops itself when idle and on `stop()`.
 * Requests wait in order here, so a cancelled one is simply dropped before it reaches Kokoro.
 */
export class VoiceWorker {
  private child: ChildProcessWithoutNullStreams | undefined;
  private starting: Promise<void> | undefined;
  private ready = false;
  private buffer: Buffer = Buffer.alloc(0);
  private header: { id: number; sampleRate: number; bytes: number } | undefined;
  private readonly queue: Pending[] = [];
  private inFlight: Pending | undefined;
  private nextId = 1;
  private idleTimer: NodeJS.Timeout | undefined;
  private crashes: number[] = [];
  private lastError = "";
  private stopped = false;
  private onReady: { resolve(): void; reject(error: Error): void } | undefined;
  private startTimer: NodeJS.Timeout | undefined;

  private readonly options: WorkerOptions;

  constructor(options: WorkerOptions) {
    this.options = options;
  }

  get running(): boolean {
    return this.child !== undefined;
  }

  /** Start the worker if it isn't running and wait until the model is loaded. */
  async prepare(): Promise<void> {
    this.stopped = false;
    this.touch();
    await this.start();
  }

  async speak(request: SpeakRequest, signal?: AbortSignal): Promise<SpeechPcm> {
    this.stopped = false;
    signal?.throwIfAborted();
    this.touch();
    await this.start();
    signal?.throwIfAborted();
    return await new Promise<SpeechPcm>((resolve, reject) => {
      const abort = () => {
        const index = this.queue.indexOf(pending);
        if (index >= 0) this.queue.splice(index, 1);
        // One already with Kokoro finishes there; its answer is dropped.
        reject(signal?.reason instanceof Error ? signal.reason : new Error("Cancelled"));
      };
      const pending: Pending = {
        id: this.nextId++,
        request,
        signal,
        resolve: (value) => { signal?.removeEventListener("abort", abort); resolve(value); },
        reject: (error) => { signal?.removeEventListener("abort", abort); reject(error); },
      };
      signal?.addEventListener("abort", abort, { once: true });
      this.queue.push(pending);
      this.pump();
    });
  }

  /** Stop the worker and fail anything waiting. Safe to call more than once. */
  stop(): void {
    this.stopped = true;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    this.kill(new Error("Live voice stopped"));
  }

  private touch(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    const idleMs = this.options.idleMs ?? 600_000;
    this.idleTimer = setTimeout(() => {
      // Still loading (a slow first start counts too) or busy: not idle yet.
      if (this.starting || this.inFlight || this.queue.length > 0) { this.touch(); return; }
      this.options.log?.("idle; stopping the voice worker until it is needed again");
      this.kill(new Error("Live voice stopped while idle"));
    }, idleMs);
    this.idleTimer.unref();
  }

  private async start(): Promise<void> {
    if (this.ready && this.child) return;
    if (this.starting) return await this.starting;
    const now = Date.now();
    this.crashes = this.crashes.filter((at) => now - at < CRASH_WINDOW_MS + CRASH_COOLDOWN_MS);
    const recent = this.crashes.filter((at) => now - at < CRASH_WINDOW_MS);
    if (recent.length >= MAX_CRASHES && now - (this.crashes.at(-1) ?? 0) < CRASH_COOLDOWN_MS) {
      throw new Error(`The voice keeps stopping${this.lastError ? ` (${this.lastError})` : ""}. Try again in a minute.`);
    }
    this.starting = new Promise<void>((resolve, reject) => {
      this.onReady = { resolve, reject };
      const child = (this.options.spawn ?? spawn)(this.options.command, [...this.options.args], {
        env: this.options.env ?? process.env,
        stdio: ["pipe", "pipe", "pipe"],
      }) as ChildProcessWithoutNullStreams;
      this.child = child;
      this.buffer = Buffer.alloc(0);
      this.header = undefined;
      this.startTimer = setTimeout(() => {
        this.lastError = "it took too long to start";
        this.kill(new Error("The voice took too long to start"));
      }, this.options.startTimeoutMs ?? 300_000);
      child.stdout.on("data", (chunk: Buffer) => this.receive(chunk));
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (text: string) => {
        for (const line of text.split("\n")) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          this.options.log?.(trimmed);
          if (!trimmed.startsWith("voice-mode:")) this.lastError = trimmed.slice(0, 300);
        }
      });
      child.on("error", (error) => {
        this.lastError = error.message;
        this.exited(child, new Error(error.message.includes("ENOENT") ? `Live voice needs uv (${this.options.command} was not found)` : error.message), true);
      });
      child.on("exit", (code, signal) => {
        // Exiting cleanly is the worker giving its memory back; it isn't a crash.
        this.exited(child, new Error(`The voice stopped (${signal ?? `exit ${String(code)}`})${this.lastError ? `: ${this.lastError}` : ""}`), code !== 0);
      });
      child.stdin.on("error", () => undefined);
    });
    try {
      await this.starting;
    } finally {
      this.starting = undefined;
    }
  }

  private exited(child: ChildProcessWithoutNullStreams, error: Error, crashed = false): void {
    if (this.child !== child) return;
    const expected = this.stopped;
    if (this.startTimer) clearTimeout(this.startTimer);
    this.startTimer = undefined;
    this.child = undefined;
    this.ready = false;
    if (!expected && crashed) this.crashes.push(Date.now());
    this.onReady?.reject(error);
    this.onReady = undefined;
    this.inFlight?.reject(error);
    this.inFlight = undefined;
    // Waiting requests start a fresh worker, unless the plugin was stopped.
    if (expected) for (const pending of this.queue.splice(0)) pending.reject(error);
    else if (this.queue.length > 0) {
      void this.start().then(() => this.pump(), (startError: Error) => {
        for (const pending of this.queue.splice(0)) pending.reject(startError);
      });
    }
  }

  private kill(error: Error): void {
    const child = this.child;
    if (!child) {
      for (const pending of this.queue.splice(0)) pending.reject(error);
      return;
    }
    const wasStopped = this.stopped;
    this.stopped = true;
    this.exited(child, error);
    for (const pending of this.queue.splice(0)) pending.reject(error);
    this.stopped = wasStopped;
    child.kill("SIGTERM");
    setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); }, 2_000).unref();
  }

  private pump(): void {
    if (!this.ready || !this.child || this.inFlight) return;
    const next = this.queue.shift();
    if (!next) return;
    if (next.signal?.aborted) { this.pump(); return; }
    this.inFlight = next;
    const timer = setTimeout(() => {
      if (this.inFlight !== next) return;
      this.lastError = "a sentence took too long";
      this.kill(new Error("The voice took too long to speak"));
    }, this.options.requestTimeoutMs ?? 60_000);
    const done = () => clearTimeout(timer);
    this.inFlight = { ...next, resolve: (value) => { done(); next.resolve(value); }, reject: (error) => { done(); next.reject(error); } };
    this.child.stdin.write(`${JSON.stringify({ id: next.id, op: "speak", ...next.request })}\n`);
  }

  /** Header lines are JSON; audio follows a header as exactly `bytes` raw bytes. */
  private receive(chunk: Buffer): void {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    for (;;) {
      if (this.header) {
        if (this.buffer.length < this.header.bytes) return;
        const pcm = Buffer.from(this.buffer.subarray(0, this.header.bytes));
        this.buffer = this.buffer.subarray(this.header.bytes);
        const { id, sampleRate } = this.header;
        this.header = undefined;
        this.answer(id, (pending) => pending.resolve({ sampleRate, pcm }));
        continue;
      }
      const newline = this.buffer.indexOf(10);
      if (newline < 0) {
        if (this.buffer.length > MAX_HEADER_BYTES) this.kill(new Error("The voice sent something unreadable"));
        return;
      }
      const line = this.buffer.subarray(0, newline).toString("utf8");
      this.buffer = this.buffer.subarray(newline + 1);
      let message: { ready?: boolean; id?: number; ok?: boolean; error?: string; sampleRate?: number; bytes?: number };
      try { message = JSON.parse(line) as typeof message; } catch { continue; }
      if (message.ready) {
        if (this.startTimer) clearTimeout(this.startTimer);
        this.startTimer = undefined;
        this.ready = true;
        this.onReady?.resolve();
        this.onReady = undefined;
        this.pump();
      } else if (message.ok && typeof message.id === "number" && typeof message.bytes === "number" && typeof message.sampleRate === "number") {
        this.header = { id: message.id, sampleRate: message.sampleRate, bytes: message.bytes };
      } else if (typeof message.id === "number") {
        const reason = message.error ?? "The voice couldn't say that";
        this.answer(message.id, (pending) => pending.reject(new Error(reason)));
      }
    }
  }

  private answer(id: number, settle: (pending: Pending) => void): void {
    const pending = this.inFlight;
    if (pending?.id !== id) return;
    this.inFlight = undefined;
    settle(pending);
    this.touch();
    this.pump();
  }
}
