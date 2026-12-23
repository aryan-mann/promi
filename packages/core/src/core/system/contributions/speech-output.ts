import {
  MAX_SPEECH_AUDIO_BYTES,
  MAX_SPEECH_SAMPLE_RATE,
  MAX_SPEECH_SECONDS,
  MIN_SPEECH_SAMPLE_RATE,
} from "@promi/protocol";

import { actionResultText } from "./composer-actions.js";
import { AppError } from "../../transport/errors.js";
import type { PluginSpeechOutput } from "../plugins/contributions.js";

/** One sentence normally takes well under a second; the first call may wait for a model download. */
export const SPEECH_TIMEOUT_MS = 120_000;
/** Getting ready may download and load the plugin's model the first time. */
export const SPEECH_PREPARE_TIMEOUT_MS = 600_000;

export interface SpeechWav {
  readonly sampleRate: number;
  readonly seconds: number;
}

/**
 * Checks the one format speech outputs return: 16-bit PCM mono WAV at 8–48 kHz, at most a minute.
 * The client plays exactly these bytes, so anything else is refused here with a plain reason.
 */
export function parseSpeechWav(bytes: Buffer, label: string): SpeechWav {
  if (bytes.byteLength > MAX_SPEECH_AUDIO_BYTES) throw unreadable(label, "its audio is too long");
  if (bytes.byteLength < 44 || bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WAVE") {
    throw unreadable(label, "it isn't WAV audio");
  }
  let offset = 12;
  let format: { channels: number; rate: number; bits: number; encoding: number } | undefined;
  while (offset + 8 <= bytes.byteLength) {
    const id = bytes.toString("ascii", offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === "fmt " && size >= 16 && body + 16 <= bytes.byteLength) {
      format = {
        encoding: bytes.readUInt16LE(body),
        channels: bytes.readUInt16LE(body + 2),
        rate: bytes.readUInt32LE(body + 4),
        bits: bytes.readUInt16LE(body + 14),
      };
    } else if (id === "data") {
      if (!format || format.encoding !== 1 || format.channels !== 1 || format.bits !== 16
        || format.rate < MIN_SPEECH_SAMPLE_RATE || format.rate > MAX_SPEECH_SAMPLE_RATE) {
        throw unreadable(label, "it isn't 16-bit mono WAV at 8–48 kHz");
      }
      const length = Math.min(size, bytes.byteLength - body) & ~1;
      const seconds = length / 2 / format.rate;
      if (seconds > MAX_SPEECH_SECONDS) throw unreadable(label, "its audio is too long");
      return { sampleRate: format.rate, seconds };
    }
    offset = body + size + (size % 2);
  }
  throw unreadable(label, "it has no audio");
}

function unreadable(label: string, reason: string): AppError {
  return new AppError("internal_error", `Promi couldn't play ${label}: ${reason}. Update the plugin.`);
}

export interface SpeechToolResult {
  readonly content: unknown;
  readonly structuredContent?: unknown;
  readonly isError?: boolean;
}

/**
 * One call to a speech output: say `text` (one sentence) and return its WAV, or, for empty text,
 * just get ready. Aborting `signal` stops the tool.
 */
export async function runSpeechOutput(options: {
  readonly output: Pick<PluginSpeechOutput, "label" | "pluginName">;
  readonly text: string;
  readonly signal: AbortSignal;
  readonly timeoutMs?: number;
  run(params: { text: string }, signal: AbortSignal): Promise<SpeechToolResult>;
}): Promise<{ readonly status: "ready" } | { readonly status: "audio"; readonly wav: Buffer; readonly seconds: number }> {
  const text = options.text.trim();
  const timeout = AbortSignal.timeout(options.timeoutMs ?? (text ? SPEECH_TIMEOUT_MS : SPEECH_PREPARE_TIMEOUT_MS));
  let result: SpeechToolResult;
  try {
    result = await options.run({ text }, AbortSignal.any([options.signal, timeout]));
  } catch (error) {
    if (timeout.aborted && !options.signal.aborted) {
      throw new AppError("internal_error", `${options.output.pluginName} took too long to speak. Try again.`);
    }
    throw error;
  }
  if (result.isError) throw new Error(actionResultText({ content: result.content }) || `${options.output.label} failed`);
  if (!text) return { status: "ready" };
  const wav = speechAudio(result.structuredContent, options.output.label);
  return { status: "audio", wav, seconds: parseSpeechWav(wav, options.output.label).seconds };
}

/** `structuredContent.audio = { mimeType: "audio/wav", data: <base64> }`. */
function speechAudio(structured: unknown, label: string): Buffer {
  const audio = structured && typeof structured === "object" && "audio" in structured ? structured.audio : undefined;
  if (!audio || typeof audio !== "object" || !("data" in audio) || typeof audio.data !== "string"
    || !("mimeType" in audio) || audio.mimeType !== "audio/wav") {
    throw unreadable(label, "it returned no audio/wav");
  }
  if (audio.data.length > Math.ceil((MAX_SPEECH_AUDIO_BYTES * 4) / 3) + 4) throw unreadable(label, "its audio is too long");
  return Buffer.from(audio.data, "base64");
}
