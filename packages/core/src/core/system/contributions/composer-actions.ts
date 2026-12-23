import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import {
  DICTATION_SAMPLE_RATE,
  MAX_COMPOSER_ACTION_FILE_BYTES,
  MAX_DICTATION_BYTES,
  MAX_DICTATION_SECONDS,
  MIN_SPEECH_SECONDS,
  speechSeconds,
  type ComposerActionOutcome,
  type ComposerActionRun,
  type ComposerDraft,
  type DictationHint,
  type DictationSettings,
} from "@promi/protocol";

import { AppError } from "../../transport/errors.js";
import type { PluginComposerAction } from "../plugins/contributions.js";

/** Shorter than this is a tap, not speech. */
export const MIN_DICTATION_SECONDS = 0.3;

export interface DictationWav {
  readonly samples: Int16Array;
  readonly seconds: number;
}

/**
 * Reads the one format the composer sends: 16 kHz mono 16-bit PCM WAV. Anything else is refused,
 * so a transcriber always receives exactly what the contract promises.
 */
export function parseDictationWav(bytes: Buffer): DictationWav {
  if (bytes.byteLength > MAX_DICTATION_BYTES) throw tooLong();
  if (bytes.byteLength < 44 || bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WAVE") {
    throw new AppError("invalid_request", "That recording could not be read. Try again.");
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
      if (!format || format.encoding !== 1 || format.channels !== 1 || format.bits !== 16 || format.rate !== DICTATION_SAMPLE_RATE) {
        throw new AppError("invalid_request", "That recording is not 16 kHz mono 16-bit WAV.");
      }
      const length = Math.min(size, bytes.byteLength - body) & ~1;
      const samples = new Int16Array(length / 2);
      for (let index = 0; index < samples.length; index += 1) samples[index] = bytes.readInt16LE(body + index * 2);
      const seconds = samples.length / DICTATION_SAMPLE_RATE;
      if (seconds > MAX_DICTATION_SECONDS + 1) throw tooLong();
      return { samples, seconds };
    }
    offset = body + size + (size % 2);
  }
  throw new AppError("invalid_request", "That recording has no audio.");
}

function tooLong(): AppError {
  return new AppError("invalid_request", `Recordings can be up to ${String(MAX_DICTATION_SECONDS / 60)} minutes long.`);
}

/**
 * A private, short-lived folder holding one collected input for the tool to read. It lives under
 * the profile's cache (never the shared temporary directory) and is removed by `dispose`.
 */
export function writeComposerActionFile(directory: string, name: string, bytes: Buffer): { path: string; dispose(): void } {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const folder = join(directory, randomUUID());
  mkdirSync(folder, { mode: 0o700 });
  const path = join(folder, safeFileName(name));
  try {
    writeFileSync(path, bytes, { mode: 0o600, flag: "wx" });
  } catch (error) {
    rmSync(folder, { recursive: true, force: true });
    throw error;
  }
  return { path, dispose: () => rmSync(folder, { recursive: true, force: true }) };
}

/** Keeps a picked file's own name for the tool, without separators, control characters or dots alone. */
export function safeFileName(name: string): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = basename(name.replaceAll("\\", "/")).replace(/[\u0000-\u001f\u007f/:*?"<>|]/gu, "_").trim().slice(-120);
  return cleaned && !/^\.+$/u.test(cleaned) ? cleaned : "file";
}

/** Inputs left behind by a crash are deleted at startup. */
export function clearComposerActionFiles(directory: string): void {
  let names: string[];
  try { names = readdirSync(directory); }
  catch { return; }
  for (const name of names) rmSync(join(directory, name), { recursive: true, force: true });
}

/** Whether a picked file fits an action's `accept` list (`image/*`, `application/pdf`, `.csv`). */
export function acceptsFile(accept: readonly string[] | undefined, name: string, mimeType: string): boolean {
  if (!accept) return true;
  const type = mimeType.toLowerCase();
  const lower = name.toLowerCase();
  return accept.some((pattern) => {
    const wanted = pattern.trim().toLowerCase();
    if (wanted.startsWith(".")) return lower.endsWith(wanted);
    if (wanted.endsWith("/*")) return type.startsWith(wanted.slice(0, -1));
    return type === wanted;
  });
}

/** Images a tool can rely on being raster pictures. SVG is left out: it can carry scripts. */
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/heic", "image/heif", "image/avif", "image/bmp"]);

/** What a composer action's tool receives (contract version 1). */
export type ComposerActionToolInput =
  | { readonly kind: "none" }
  | { readonly kind: "selection"; readonly text: string }
  | {
      readonly kind: "audio";
      readonly path: string;
      readonly mimeType: "audio/wav";
      readonly seconds: number;
      readonly language: string;
      readonly hints: readonly DictationHint[];
    }
  | { readonly kind: "file" | "image"; readonly path: string; readonly name: string; readonly mimeType: string; readonly size: number };

export interface ComposerActionToolParams {
  readonly action: string;
  readonly input: ComposerActionToolInput;
  readonly draft: ComposerDraft;
}

/**
 * The text of a tool's result: `structuredContent.text` when present, otherwise its text content.
 * Whitespace at either end is dropped.
 */
export function actionResultText(result: { content?: unknown; structuredContent?: unknown }): string {
  const structured = result.structuredContent;
  if (structured && typeof structured === "object" && "text" in structured && typeof structured.text === "string") {
    return structured.text.trim();
  }
  const content = Array.isArray(result.content) ? result.content : [];
  return content
    .flatMap((part: unknown) => part && typeof part === "object" && "type" in part && part.type === "text" && "text" in part && typeof part.text === "string" ? [part.text] : [])
    .join("")
    .trim();
}

/**
 * Sending needs the user's approval for the plugin: for a `send` action, and for voice mode, which
 * sends what an audio action hears without showing it first. Voice mode only uses audio actions.
 */
export function checkComposerActionAccess(
  action: Pick<PluginComposerAction, "label" | "input" | "result" | "pluginName">,
  request: Pick<ComposerActionRun, "voice">,
  sendAllowed: boolean,
): void {
  if (request.voice && action.input !== "audio") throw new AppError("invalid_request", `${action.label} doesn't listen, so voice mode can't use it.`);
  if ((action.result === "send" || request.voice) && !sendAllowed) {
    throw new AppError("invalid_request", `Allow ${action.pluginName} to send messages before using ${request.voice ? "voice mode" : action.label}.`);
  }
}

/** Voice mode sends what it heard as the user's message, whatever the action does in the composer. */
export function composerActionResult(request: Pick<ComposerActionRun, "voice">, outcome: ComposerActionOutcome): ComposerActionOutcome {
  return request.voice && outcome.status === "done" ? { ...outcome, result: "send" } : outcome;
}

/** How long a composer action's tool may take. */
export const COMPOSER_ACTION_TIMEOUT_MS = 90_000;

/**
 * One run of one composer action: check what the client collected against the action, keep any
 * file on disk only while the tool runs, and return the tool's text with the action's result kind.
 * Silent recordings are never sent, since speech tools invent words for them.
 */
export async function runComposerAction(options: {
  readonly action: Pick<PluginComposerAction, "id" | "label" | "input" | "result" | "accept" | "languages" | "pluginName">;
  readonly request: ComposerActionRun;
  readonly dictation: DictationSettings;
  /** Private folder for temporary files, such as the profile's `cache/composer-actions`. */
  readonly directory: string;
  readonly signal: AbortSignal;
  readonly timeoutMs?: number;
  run(params: ComposerActionToolParams, signal: AbortSignal): Promise<string>;
}): Promise<ComposerActionOutcome> {
  const { action, request } = options;
  if (request.input.kind !== action.input) {
    throw new AppError("invalid_request", `${action.label} expects ${action.input === "none" ? "no input" : `a ${action.input}`}, not a ${request.input.kind}.`);
  }
  let file: { path: string; dispose(): void } | undefined;
  let input: ComposerActionToolInput;
  switch (request.input.kind) {
    case "none":
      input = { kind: "none" };
      break;
    case "selection":
      input = { kind: "selection", text: request.input.text };
      break;
    case "audio": {
      const audio = Buffer.from(request.input.data, "base64");
      const wav = parseDictationWav(audio);
      if (wav.seconds < MIN_DICTATION_SECONDS || speechSeconds(wav.samples) < MIN_SPEECH_SECONDS) return { status: "silent" };
      const { languages } = action;
      // A language the tool doesn't list would only fail; its first language is the better guess.
      const language = !languages || languages.includes(options.dictation.language)
        ? options.dictation.language
        : languages[0] ?? options.dictation.language;
      file = writeComposerActionFile(options.directory, "recording.wav", audio);
      input = { kind: "audio", path: file.path, mimeType: "audio/wav", seconds: Math.round(wav.seconds * 100) / 100, language, hints: options.dictation.vocabulary };
      break;
    }
    case "file":
    case "image": {
      const { kind, name, mimeType } = request.input;
      const bytes = Buffer.from(request.input.data, "base64");
      if (bytes.byteLength > MAX_COMPOSER_ACTION_FILE_BYTES) {
        throw new AppError("invalid_request", `Files can be up to ${String(MAX_COMPOSER_ACTION_FILE_BYTES / 1024 / 1024)} MB.`);
      }
      if (bytes.byteLength === 0) throw new AppError("invalid_request", "That file is empty.");
      if (kind === "image" && !IMAGE_TYPES.has(mimeType.toLowerCase())) {
        throw new AppError("invalid_request", "Choose a PNG, JPEG, GIF, WebP, HEIC, AVIF or BMP image.");
      }
      if (!acceptsFile(action.accept, name, mimeType)) {
        throw new AppError("invalid_request", `${action.label} doesn't take that kind of file.`);
      }
      file = writeComposerActionFile(options.directory, name, bytes);
      input = { kind, path: file.path, name: safeFileName(name), mimeType, size: bytes.byteLength };
      break;
    }
  }
  const timeout = AbortSignal.timeout(options.timeoutMs ?? COMPOSER_ACTION_TIMEOUT_MS);
  try {
    const text = (await options.run({ action: action.id, input, draft: request.draft }, AbortSignal.any([options.signal, timeout]))).trim();
    if (!text && action.input === "audio") return { status: "silent" };
    return { status: "done", text, result: action.result };
  } catch (error) {
    if (timeout.aborted && !options.signal.aborted) {
      throw new AppError("internal_error", `${options.action.pluginName} took too long to answer. Try again.`);
    }
    throw error;
  } finally {
    file?.dispose();
  }
}
