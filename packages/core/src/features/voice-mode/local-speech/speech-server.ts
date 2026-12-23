import { createHash } from "node:crypto";
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The Python worker live voice runs with `uv run --script`. It lives here as text, so the built
 * core needs no extra asset: it is written beside the model files, named by its hash, before the
 * first start. Its dependencies are declared inline (PEP 723), and uv caches them.
 */
export const SPEECH_SERVER_SOURCE = String.raw`# /// script
# requires-python = ">=3.10,<3.15"
# dependencies = [
#   "kokoro-onnx==0.6.1",
# ]
# ///
"""Kokoro speech for live voice in Promi's voice mode.

A long-lived worker: it loads the model once, then answers one request at a time on stdin.

Requests are JSON lines:
  {"id": 1, "op": "speak", "text": "Hello.", "voice": "af_heart", "speed": 1.0}
Answers are a JSON header line, followed for audio by exactly 'bytes' bytes of 16-bit mono PCM:
  {"id": 1, "ok": true, "sampleRate": 24000, "bytes": 48000}
  {"id": 1, "ok": false, "error": "Unknown voice zz_none"}
The first line is {"ready": true, ...} once the model is loaded. Logs go to stderr.
"""

import json
import os
import resource
import sys
import time

MODEL = sys.argv[1]
VOICES = sys.argv[2]
THREADS = max(1, int(os.environ.get("VOICE_MODE_THREADS", "0") or 0) or min(4, os.cpu_count() or 4))
# The worker exits (and the plugin starts a fresh one) once it has grown past this.
MAX_RSS_MB = int(os.environ.get("VOICE_MODE_MAX_RSS_MB", "1500"))
# A short silence after each sentence, so back-to-back clips sound like speech, not a rush.
TAIL_SECONDS = 0.12
LANGUAGES = {"a": "en-us", "b": "en-gb"}


def log(message: str) -> None:
    print(f"voice-mode: {message}", file=sys.stderr, flush=True)


def rss_mb() -> float:
    usage = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    # Linux reports kilobytes, macOS bytes.
    return usage / 1024 / 1024 if sys.platform == "darwin" else usage / 1024


def main() -> None:
    started = time.monotonic()
    import numpy as np
    import onnxruntime as rt
    from kokoro_onnx import Kokoro

    options = rt.SessionOptions()
    options.intra_op_num_threads = THREADS
    options.inter_op_num_threads = 1
    session = rt.InferenceSession(MODEL, options, providers=["CPUExecutionProvider"])
    kokoro = Kokoro.from_session(session, VOICES)
    voices = set(kokoro.get_voices())
    # A tiny warm-up, so the first real sentence isn't slow.
    kokoro.create("Ready.", voice="af_heart", speed=1.0, lang="en-us")
    out = sys.stdout.buffer
    out.write((json.dumps({"ready": True, "seconds": round(time.monotonic() - started, 2), "threads": THREADS}) + "\n").encode())
    out.flush()
    log(f"ready in {time.monotonic() - started:.2f}s with {THREADS} threads")

    for line in sys.stdin.buffer:
        try:
            request = json.loads(line)
        except ValueError:
            continue
        ident = request.get("id")
        try:
            if request.get("op") != "speak":
                raise ValueError(f"Unknown request {request.get('op')!r}")
            text = str(request.get("text", "")).strip()
            voice = str(request.get("voice") or "af_heart")
            speed = float(request.get("speed") or 1.0)
            if voice not in voices:
                raise ValueError(f"Unknown voice {voice}")
            if not 0.5 <= speed <= 2.0:
                raise ValueError("Speed must be between 0.5 and 2")
            if not text:
                raise ValueError("Nothing to say")
            began = time.monotonic()
            audio, rate = kokoro.create(text, voice=voice, speed=speed, lang=LANGUAGES.get(voice[0], "en-us"))
            audio = np.concatenate([np.asarray(audio, dtype=np.float32), np.zeros(int(rate * TAIL_SECONDS), dtype=np.float32)])
            pcm = (np.clip(audio, -1.0, 1.0) * 32767.0).astype("<i2").tobytes()
            header = {"id": ident, "ok": True, "sampleRate": int(rate), "bytes": len(pcm), "seconds": round(time.monotonic() - began, 3)}
            out.write((json.dumps(header) + "\n").encode())
            out.write(pcm)
            out.flush()
        except Exception as error:  # noqa: BLE001 - every failure goes back to the plugin as text.
            out.write((json.dumps({"id": ident, "ok": False, "error": str(error) or type(error).__name__}) + "\n").encode())
            out.flush()
        if rss_mb() > MAX_RSS_MB:
            log(f"using {rss_mb():.0f} MB, more than {MAX_RSS_MB} MB; exiting so a fresh worker starts")
            return


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
`;

/** Writes the worker script into `directory` once per version and returns its path. */
export function writeSpeechServer(directory: string, source: string = SPEECH_SERVER_SOURCE): string {
  const digest = createHash("sha256").update(source).digest("hex").slice(0, 12);
  const path = join(directory, `speech-server-${digest}.py`);
  if (existsSync(path)) return path;
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const partial = `${path}.${String(process.pid)}.partial`;
  writeFileSync(partial, source, { mode: 0o600 });
  renameSync(partial, path);
  return path;
}
