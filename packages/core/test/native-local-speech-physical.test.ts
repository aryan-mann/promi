// UNRUN isolated local-speech ownership with a synthetic PHYSICAL PCM dependency.
// Does not claim production Kokoro/VoiceWorker protocol/model-cache/Ready coverage.
import { expect, it } from 'vitest';
import { createLocalSpeechOwner, type LocalSpeechPhysicalBackend } from '../src/features/voice-mode/local-speech/index.js';
function gate<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
it('holds lazily, acquires one physical dependency, and encodes its PCM in the actual ownership pipeline', async () => {
  let acquired = 0, preparations = 0, stops = 0;
  const pcm = Buffer.alloc(4800);
  const owner = createLocalSpeechOwner({ physicalBackend: async () => {
    acquired++;
    return { async prepare() { preparations++; }, async speak() { return { pcm, sampleRate: 24000 }; }, stop() { stops++; } };
  } });
  const a = owner.hold(), b = owner.hold(); expect(acquired).toBe(0);
  await owner.prepare('/not-opened-physical-boundary');
  expect(preparations).toBe(1); expect(acquired).toBe(1);
  const audio = await owner.speak('/not-opened-physical-boundary', { text: 'x', voice: 'af_heart', speed: 1 });
  expect(audio.wav.subarray(44)).toEqual(pcm); expect(audio.seconds).toBe(0.1);
  a(); expect(stops).toBe(0); b(); b(); expect(stops).toBe(1);
  owner.close(); expect(stops).toBe(1);
  await expect(owner.prepare('/not-opened')).rejects.toThrow('closed');
});
it('drops and stops a physical dependency arriving after last-holder release, rather than reviving an abandoned owner', async () => {
  const opening = gate<LocalSpeechPhysicalBackend>(); let stops = 0;
  const owner = createLocalSpeechOwner({ physicalBackend: () => opening.promise }), release = owner.hold();
  const preparing = owner.prepare('/not-opened'); const rejected = expect(preparing).rejects.toThrow('cancelled');
  release(); owner.close();
  opening.resolve({ async prepare() {}, async speak() { return { pcm: Buffer.alloc(2), sampleRate: 24000 }; }, stop() { stops++; } });
  await rejected; expect(stops).toBe(1);
});
it('does not publish late PCM after cancellation even if physical inference ignores abort', async () => {
  const result = gate<{ pcm: Buffer; sampleRate: number }>(), entered = gate<void>();
  const owner = createLocalSpeechOwner({ physicalBackend: async () => ({
    async prepare() {}, async speak() { entered.resolve(); return result.promise; }, stop() {},
  }) });
  const release = owner.hold(), controller = new AbortController();
  const pending = owner.speak('/not-opened', { text: 'x', voice: 'af_heart', speed: 1 }, controller.signal);
  const rejected = expect(pending).rejects.toThrow(); await entered.promise; controller.abort();
  result.resolve({ pcm: Buffer.alloc(4800), sampleRate: 24000 }); await rejected; release(); owner.close();
});
