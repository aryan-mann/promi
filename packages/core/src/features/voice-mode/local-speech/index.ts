/** Local speech ownership. Production uses verified pinned assets and the real Python
 * protocol worker. Only the physical inference dependency may be supplied by a trusted
 * launcher; this module still owns acquisition, holders, cancellation and WAV encoding. */
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { ensureModelFiles } from './models.js';
import { writeSpeechServer } from './speech-server.js';
import { pcmToWav } from './wav.js';
import { VoiceWorker, type SpeakRequest, type SpeechPcm } from './worker.js';

export function findUv(): string {
  const configured = process.env.VOICE_MODE_UV;
  if (configured) return configured;
  const candidates = [
    ...(process.env.PATH ?? '').split(delimiter).filter(Boolean).map(dir => join(dir, 'uv')),
    join(homedir(), '.local', 'bin', 'uv'), join(homedir(), '.cargo', 'bin', 'uv'),
    '/opt/homebrew/bin/uv', '/usr/local/bin/uv',
  ];
  return candidates.find(path => existsSync(path)) ?? 'uv';
}
/** Physical PCM boundary only. No tool/session/permission/HTTP/source access, no WAV or
 * Ready flag. prepare means this selected backend is usable, NOT production Kokoro Ready.
 * stop must release physical resources and permit a subsequent explicit prepare/speak. */
export interface LocalSpeechPhysicalBackend {
  prepare(): Promise<void>;
  speak(request: SpeakRequest, signal?: AbortSignal): Promise<SpeechPcm>;
  stop(): void;
}
export interface LocalSpeechPhysicalOptions {
  readonly physicalBackend?: () => Promise<LocalSpeechPhysicalBackend>;
}
interface Shared {
  worker: LocalSpeechPhysicalBackend | undefined;
  opening?: Promise<LocalSpeechPhysicalBackend>;
  models: Promise<Record<string, string>> | undefined;
  readonly holders: Set<symbol>;
  generation: number;
}
function fresh(): Shared { return { worker: undefined, models: undefined, holders: new Set(), generation: 0 }; }
const SHARED_KEY = Symbol.for('promi.voice-mode.local-speech');
function shared(): Shared {
  const holder = globalThis as unknown as Record<symbol, Shared | undefined>;
  holder[SHARED_KEY] ??= fresh();
  return holder[SHARED_KEY];
}
/** A host-owned instance. An explicit physical backend is isolated from the production
 * singleton and never populates/claims production model cache, hashes or Ready state. */
export function createLocalSpeechOwner(options: LocalSpeechPhysicalOptions = {}) {
  const physical = options.physicalBackend;
  const state = physical ? fresh() : shared();
  let closed = false, released = false;
  const check = () => { if (closed) throw new Error('Local speech owner closed'); };
  async function worker(agentDir: string): Promise<LocalSpeechPhysicalBackend> {
    check(); released = false;
    if (state.worker) return state.worker;
    if (state.opening) return state.opening;
    const generation = state.generation;
    const opening = (async () => {
      let backend: LocalSpeechPhysicalBackend;
      if (physical) backend = await physical();
      else {
        const directory = process.env.VOICE_MODE_CACHE_DIR || join(agentDir, 'cache', 'voice-mode', 'local');
        // Production unchanged: downloads are NOT given test bytes or test checksums.
        state.models ??= ensureModelFiles(directory).catch((error: unknown) => { state.models = undefined; throw error; });
        const files = await state.models;
        if (closed || generation !== state.generation) throw new Error('Local speech acquisition cancelled');
        const server = writeSpeechServer(directory);
        backend = new VoiceWorker({ command: findUv(),
          args: ['run', '--quiet', '--script', server, files['kokoro-v1.0.int8.onnx']!, files['voices-v1.0.bin']!],
          env: { ...process.env, PYTHONUNBUFFERED: '1' },
          log: message => { if (process.env.VOICE_MODE_DEBUG) console.error(message); },
        });
      }
      if (closed || generation !== state.generation) { backend.stop(); throw new Error('Local speech acquisition cancelled'); }
      state.worker = backend; return backend;
    })();
    state.opening = opening;
    try { return await opening; }
    finally { if (state.opening === opening) state.opening = undefined; }
  }
  const owned = new Set<symbol>();
  return {
    hold(): () => void {
      check(); released = false; const key = Symbol('session'); owned.add(key); state.holders.add(key);
      return () => {
        if (!owned.delete(key)) return;
        state.holders.delete(key);
        if (state.holders.size === 0) { state.generation++; released = true; state.worker?.stop(); }
      };
    },
    async prepare(agentDir: string): Promise<void> { await (await worker(agentDir)).prepare(); check(); },
    async speak(agentDir: string, request: SpeakRequest, signal?: AbortSignal): Promise<{ wav: Buffer; seconds: number }> {
      check(); signal?.throwIfAborted();
      const { sampleRate, pcm } = await (await worker(agentDir)).speak(request, signal);
      check(); signal?.throwIfAborted();
      if (!Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 96000 || !Buffer.isBuffer(pcm) || pcm.length % 2 || pcm.length > sampleRate * 2 * 300) throw new Error('Invalid physical speech PCM');
      return { wav: pcmToWav(pcm, sampleRate), seconds: pcm.length / 2 / sampleRate };
    },
    close(): void {
      if (closed) return; closed = true;
      for (const key of owned) state.holders.delete(key);
      owned.clear();
      if (state.holders.size === 0 && !released) { state.generation++; released = true; state.worker?.stop(); }
    },
  };
}
const defaultOwner = createLocalSpeechOwner();
export const holdLocalSpeech = defaultOwner.hold;
export const prepareLocalSpeech = defaultOwner.prepare;
export const speakLocally = defaultOwner.speak;
