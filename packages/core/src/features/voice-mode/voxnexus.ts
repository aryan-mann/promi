import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { VOXNEXUS_BYTES, VOXNEXUS_FILES } from "@promi/protocol";
import { z } from "zod";
import { findUv } from "./local-speech/index.js";

// Publisher revision 4e25a9508c73841d9cf364dc3e807095a3cc2410, offline-int8/.
// HF publishes SHA-256 for LFS objects and the Git blob identity for the vocabulary.
const DIGESTS = {
  "encoder.onnx": "1a82ae06232807a7d3bdabdc85b8d1b480e716466638eeac10717bf2cdb7525b",
  "decoder.onnx": "48304c8f7780b9aa4dc5b500649a85196eebc7d35bc6a5f4474f617a1b5d941e",
  "joiner.onnx": "81aa3e008fb45219f626da29f1a135e894b5bffa6fdc298e74e067b60fbb5d86",
  "tokens.txt": "cecc0ae78ab3cd051a050818df6cf111ef553939",
};
function verify(name: keyof typeof DIGESTS, bytes: Buffer) {
  const hash = name === "tokens.txt" ? createHash("sha1").update(`blob ${bytes.length}\0`) : createHash("sha256");
  if (hash.update(bytes).digest("hex") !== DIGESTS[name]) throw new Error(`Check ${name}. Use the original VoxNexus offline-int8 files.`);
}

// No user paths, drafts, vocabulary, or audio on the command line. One length-prefixed
// 16 kHz PCM clip at a time. Split long clips near a quiet point to bound encoder memory.
const PYTHON = String.raw`
import json, sys, struct
import numpy as np
import sherpa_onnx
recognizer = sherpa_onnx.OfflineRecognizer.from_transducer(
    tokens='tokens.txt', encoder='encoder.onnx', decoder='decoder.onnx', joiner='joiner.onnx',
    sample_rate=16000, feature_dim=80, num_threads=4, provider='cpu',
    decoding_method='modified_beam_search', max_active_paths=4, blank_penalty=0.0)

def transcribe(data):
    audio = np.frombuffer(data, dtype='<i2').astype(np.float32) / 32768.0
    parts = []
    while len(audio):
        end = len(audio)
        if end > 480000:
            windows = audio[384000:480000].reshape(-1, 800)
            end = 384400 + 800 * int(np.argmin(np.mean(windows ** 2, axis=1)))
        stream = recognizer.create_stream()
        stream.accept_waveform(16000, audio[:end])
        recognizer.decode_stream(stream)
        parts.append(stream.result.text.strip())
        audio = audio[end:]
    return ' '.join(parts).strip()

print(json.dumps('ready'), flush=True)
while header := sys.stdin.buffer.read(4):
    size, = struct.unpack('<I', header)
    data = sys.stdin.buffer.read(size)
    if len(data) != size: break
    print(json.dumps(transcribe(data)), flush=True)
    del data
`;

/** Only explicit installation can install dependencies. Normal recognition is offline. */
function start(directory: string, setup: boolean) {
  const child = spawn(findUv(), ["run", "--quiet", "--no-config", "--no-project", "--no-build",
    ...(setup ? [] : ["--offline", "--no-python-downloads"]), "--python", "3.12",
    "--with", "sherpa-onnx==2.0.4", "--with", "numpy==2.2.6", "python", "-I", "-c", PYTHON],
  { cwd: directory, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  let line = "", stopped = false;
  let pending: { resolve(value: string): void; reject(error: Error): void } | undefined;
  function stop() {
    if (stopped) return;
    stopped = true;
    child.stdin.destroy(); child.kill();
    pending?.reject(new Error(setup ? "Could not prepare VoxNexus. Check that uv is installed and online, then try again." : "Could not start local dictation. Reinstall VoxNexus in Settings → Voice."));
    pending = undefined;
  }
  child.on("error", stop).on("close", stop);
  child.stdin.on("error", stop);
  child.stdout.setEncoding("utf8").on("error", stop).on("data", (chunk: string) => {
    line += chunk;
    if (line.length > 256 * 1024 || !pending) return stop();
    if (!line.endsWith("\n")) return;
    try {
      const value = z.string().parse(JSON.parse(line));
      line = ""; pending.resolve(value); pending = undefined;
    } catch { stop(); }
  });
  async function receive(signal: AbortSignal, audio?: Buffer) {
    signal.throwIfAborted();
    if (stopped || pending) throw new Error("Local dictation unavailable.");
    signal.addEventListener("abort", stop, { once: true });
    try {
      return await new Promise<string>((resolve, reject) => {
        pending = { resolve, reject };
        if (audio) {
          const length = Buffer.alloc(4); length.writeUInt32LE(audio.length);
          child.stdin.write(length); child.stdin.write(audio);
        }
      });
    } finally { signal.removeEventListener("abort", stop); }
  }
  return { stop, receive, get stopped() { return stopped; } };
}

/** One warm CPU worker per profile. No discovery-time Python, download or network probe. */
export function createVoxNexus(cache: string) {
  const root = join(cache, "voice-mode"), directory = join(root, "voxnexus-en-v1-int8");
  let worker: ReturnType<typeof start> | undefined, idle: NodeJS.Timeout | undefined;
  let busy = false;
  const stop = () => { clearTimeout(idle); worker?.stop(); worker = undefined; };
  function installed() {
    try {
      if (!lstatSync(directory).isDirectory()) return false;
      return VOXNEXUS_FILES.every(file => {
        const stat = lstatSync(join(directory, file.name));
        return stat.isFile() && stat.size === file.bytes;
      });
    } catch { return false; }
  }
  async function open(path: string, setup: boolean, signal: AbortSignal) {
    signal.throwIfAborted();
    const next = start(path, setup);
    try {
      if (await next.receive(signal) !== "ready") throw new Error("VoxNexus did not start.");
      return next;
    } catch (error) { next.stop(); throw error; }
  }
  return {
    installed, stop,
    async install(data: Buffer, abort: AbortSignal) {
      if (busy) throw new Error("VoxNexus is busy. Try again shortly.");
      if (data.length !== VOXNEXUS_BYTES) throw new Error("Choose the four VoxNexus offline-int8 files.");
      const signal = AbortSignal.any([abort, AbortSignal.timeout(300_000)]);
      let offset = 0;
      const files = VOXNEXUS_FILES.map(({ name, bytes }) => {
        const part = data.subarray(offset, offset + bytes); offset += bytes;
        verify(name, part);
        return { name, part };
      });
      busy = true; stop();
      let staging: string | undefined;
      try {
        await mkdir(root, { recursive: true, mode: 0o700 });
        staging = await mkdtemp(join(root, "voxnexus-import-"));
        for (const { name, part } of files) await writeFile(join(staging, name), part, { mode: 0o600, flag: "wx", signal });
        (await open(staging, true, signal)).stop();
        signal.throwIfAborted();
        // Only publish a complete, loadable bundle. Replace only our four model files on repair.
        await mkdir(directory, { recursive: true, mode: 0o700 });
        if (!lstatSync(directory).isDirectory()) throw new Error("Invalid model folder.");
        for (const { name } of files) await rename(join(staging, name), join(directory, name));
      } finally {
        busy = false;
        if (staging) await rm(staging, { recursive: true, force: true });
      }
    },
    async transcribe(samples: Int16Array, signal: AbortSignal) {
      signal.throwIfAborted();
      if (busy) throw new Error("Local dictation is busy. Try again shortly.");
      if (!installed()) throw new Error("Install VoxNexus in Settings → Voice first.");
      busy = true; clearTimeout(idle);
      try {
        if (!worker || worker.stopped) {
          for (const file of VOXNEXUS_FILES) verify(file.name, await readFile(join(directory, file.name), { signal }));
          worker = await open(directory, false, signal);
        }
        const text = await worker.receive(signal, Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength));
        signal.throwIfAborted();
        idle = setTimeout(stop, 120_000); idle.unref();
        return text;
      } catch (error) { stop(); throw error; }
      finally { busy = false; samples.fill(0); }
    },
  };
}
