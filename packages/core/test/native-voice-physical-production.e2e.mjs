// UNRUN. Real built HTTP -> core Voice -> existing local
// speech hold/prepare/speak owner -> synthetic PHYSICAL PCM inference -> real WAV pipeline.
// This proves no Kokoro quality, production model availability, Python Ready or devices.
import { mkdtemp, realpath, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, openAcceptance, removeScratch, wait } from './native-private-production-support.mjs';
const root = await realpath(await mkdtemp(join(tmpdir(), 'promi-voice-physical-built-')));
// A broken candidate must fail on denied synthetic download, never consume a live cache.
process.env.VOICE_MODE_CACHE_DIR = join(root, 'forbidden-production-model-cache');
const original = globalThis.fetch;
let forbiddenNetwork = 0;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') return original(input, init);
  forbiddenNetwork++; throw new Error('No speech assets/network are authorized for physical synthetic acceptance');
};
let factories = 0, preparations = 0, speaks = 0, stops = 0, mode = 'normal', prepareReleased = false, enterPrepare, releasePrepare, enterSpeak, abortObserved;
const preparationEntered = new Promise(r => { enterPrepare = r; });
const preparationRelease = new Promise(r => { releasePrepare = () => { prepareReleased = true; r(); }; });
const speakingEntered = new Promise(r => { enterSpeak = r; });
const speakingAborted = new Promise(r => { abortObserved = r; });
const pcm = Buffer.alloc(2400 * 2);
for (let i = 0; i < 2400; i++) pcm.writeInt16LE(Math.round(Math.sin(i * 0.2) * 10000), i * 2);
const speechPhysical = { physicalBackend: async () => {
  factories++;
  return {
    async prepare() { preparations++; enterPrepare(); await preparationRelease; },
    async speak(request, signal) {
      speaks++; assert.equal(request.voice, 'af_heart'); assert.equal(request.speed, 1);
      assert.equal(request.text, mode === 'wait' ? 'CANCEL_PHYSICAL_SENTENCE' : 'SYNTHETIC_PHYSICAL_SENTENCE');
      if (mode === 'wait') {
        enterSpeak();
        return new Promise((_resolve, reject) => {
          const abort = () => { cancelled = true; abortObserved(); reject(new Error('physical inference cancelled')); };
          signal.addEventListener('abort', abort, { once: true }); if (signal.aborted) abort();
        });
      }
      assert.ok(prepareReleased, 'test prepared its selected physical dependency before inference');
      return { pcm: Buffer.from(pcm), sampleRate: 24000 };
    },
    stop() { stops++; },
  };
} };
let f, cancelled = false;
try {
  f = await openAcceptance(root, { speechPhysical });
  assert.equal(factories, 0);
  const route = `/app/sessions/${f.chat.id}/speech/voice-mode/voice`;
  async function speech(text, signal) {
    return original(`${f.app.connection.httpOrigin}${route}`, { method: 'POST', signal,
      headers: { Authorization: `Bearer ${f.app.connection.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
  }
  await wait(async () => (await f.ok('/app/plugins/speech-outputs')).outputs.find(o => o.plugin === 'voice-mode' && o.id === 'voice')?.setup,
    setup => setup?.setting === 'localVoice', 'the local voice is offered before first use');
  assert.notEqual((await speech('SYNTHETIC_PHYSICAL_SENTENCE')).status, 200);
  assert.equal(factories, 0, 'an offered default is not consent to use the backend');
  await f.ok('/app/config', 'PATCH', { voice: { localVoice: false } });
  assert.notEqual((await speech('SYNTHETIC_PHYSICAL_SENTENCE')).status, 200);
  assert.equal(factories, 0, 'saved opt-out must not acquire model/backend');
  await f.ok('/app/config', 'PATCH', { voice: { localVoice: true } });
  assert.equal(factories, 0, 'opt-in alone does not download/start inference');
  assert.ok((await f.ok('/app/plugins/speech-outputs')).outputs.some(o => o.plugin === 'voice-mode' && o.id === 'voice'));
  const before = JSON.stringify(await f.trajectory());
  let prepared = false;
  const pendingPrepare = speech('').then(response => { prepared = true; return response; });
  await wait(() => preparations, n => n === 1, 'real host prepare reaches selected physical dependency');
  await preparationEntered;
  assert.equal(prepared, false, 'no invented readiness before physical prepare settles');
  releasePrepare(); assert.equal((await pendingPrepare).status, 204);
  assert.equal(factories, 1); assert.equal(preparations, 1);
  const audio = await speech('SYNTHETIC_PHYSICAL_SENTENCE');
  assert.equal(audio.status, 200); assert.equal(audio.headers.get('content-type'), 'audio/wav');
  const bytes = Buffer.from(await audio.arrayBuffer());
  assert.equal(bytes.toString('ascii', 0, 4), 'RIFF'); assert.equal(bytes.toString('ascii', 8, 12), 'WAVE');
  assert.equal(bytes.readUInt16LE(20), 1); assert.equal(bytes.readUInt16LE(22), 1);
  assert.equal(bytes.readUInt32LE(24), 24000); assert.equal(bytes.readUInt16LE(34), 16);
  assert.deepEqual(bytes.subarray(44), pcm, 'WAV encoding belongs to real local-speech owner');
  assert.equal(speaks, 1); assert.equal(JSON.stringify(await f.trajectory()), before, 'speech never creates chat turns');
  mode = 'wait';
  const controller = new AbortController(), pending = speech('CANCEL_PHYSICAL_SENTENCE', controller.signal);
  const rejected = assert.rejects(pending);
  await wait(() => speaks, n => n === 2, 'physical speech dispatch'); await speakingEntered;
  controller.abort(); await rejected;
  await wait(() => cancelled, Boolean, 'native cancellation reaches physical inference'); await speakingAborted;
  assert.equal(JSON.stringify(await f.trajectory()), before);
  assert.equal(forbiddenNetwork, 0); await assert.rejects(access(join(f.paths.agentDir, 'cache', 'voice-mode', 'local')));
  await f.close(); f = undefined;
  assert.equal(stops, 1, 'last real audio-owner holder releases physical resources exactly once');
} finally {
  releasePrepare();
  try { await f?.close(); } finally { globalThis.fetch = original; await removeScratch(root); }
}
