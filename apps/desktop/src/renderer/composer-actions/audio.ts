import { DICTATION_SAMPLE_RATE } from "@promi/protocol";

/**
 * Mix channels down to mono and resample to 16 kHz. Each output sample averages the input samples
 * it covers, which filters out most sound above what 16 kHz can carry instead of folding it back
 * into the speech band.
 */
export function resampleToDictationRate(channels: readonly Float32Array[], rate: number): Float32Array {
  const length = channels[0]?.length ?? 0;
  if (length === 0 || rate <= 0) return new Float32Array(0);
  const mono = new Float32Array(length);
  for (const channel of channels) {
    for (let index = 0; index < length; index += 1) mono[index] = (mono[index] ?? 0) + (channel[index] ?? 0) / channels.length;
  }
  if (rate === DICTATION_SAMPLE_RATE) return mono;
  const ratio = rate / DICTATION_SAMPLE_RATE;
  const output = new Float32Array(Math.floor(length / ratio));
  for (let index = 0; index < output.length; index += 1) {
    const center = index * ratio;
    if (ratio < 1) {
      const left = Math.floor(center);
      const fraction = center - left;
      output[index] = (mono[left] ?? 0) * (1 - fraction) + (mono[Math.min(left + 1, length - 1)] ?? 0) * fraction;
      continue;
    }
    const from = Math.max(0, Math.floor(center - ratio / 2));
    const to = Math.min(length, Math.ceil(center + ratio / 2));
    let sum = 0;
    for (let source = from; source < to; source += 1) sum += mono[source] ?? 0;
    output[index] = to > from ? sum / (to - from) : 0;
  }
  return output;
}

/** Float samples in [-1, 1] as 16-bit PCM, clipping anything louder. */
export function toPcm16(samples: Float32Array): Int16Array {
  const pcm = new Int16Array(samples.length);
  for (let index = 0; index < samples.length; index += 1) {
    const value = Math.max(-1, Math.min(1, samples[index] ?? 0));
    pcm[index] = value < 0 ? Math.round(value * 0x8000) : Math.round(value * 0x7fff);
  }
  return pcm;
}

/** A mono 16-bit PCM WAV file: what dictation sends to Promi. */
export function encodeWav(pcm: Int16Array, rate = DICTATION_SAMPLE_RATE): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(44 + pcm.length * 2);
  const view = new DataView(bytes.buffer);
  const ascii = (offset: number, text: string) => {
    for (let index = 0; index < text.length; index += 1) view.setUint8(offset + index, text.charCodeAt(index));
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + pcm.length * 2, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, pcm.length * 2, true);
  for (let index = 0; index < pcm.length; index += 1) view.setInt16(44 + index * 2, pcm[index] ?? 0, true);
  return bytes;
}

/** `m:ss` for a recording timer. */
export function formatDictationTime(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(whole / 60))}:${String(whole % 60).padStart(2, "0")}`;
}

/** Plain words for why the browser would not record. */
export function microphoneErrorMessage(error: unknown): string {
  const name = error instanceof DOMException || error instanceof Error ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Microphone access is blocked. Allow it for Promi in your browser's site settings, then try again.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No microphone was found.";
  if (name === "NotReadableError" || name === "AbortError") {
    return "The microphone is busy or unavailable. Close other apps using it, then try again.";
  }
  return `Could not start the microphone${error instanceof Error && error.message ? `: ${error.message}` : "."}`;
}
