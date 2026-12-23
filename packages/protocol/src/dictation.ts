import { DICTATION_SAMPLE_RATE } from "./core.js";

/** Below this much speech a recording is treated as silent and never transcribed. */
export const MIN_SPEECH_SECONDS = 0.2;
/** How long a browser's noise suppression and gain control take to settle after recording starts. */
const SETTLING_SECONDS = 0.5;

/**
 * Seconds of a recording that sound like someone talking. Transcribers invent words for silence
 * and noise (often "Thank you."), so a recording with too little of this is not sent at all.
 *
 * A 30 ms frame counts when it is not near digital silence and at least 10 dB louder than both
 * the recording's quietest tenth and the quietest frame within 0.3 s of it. Speech rises and falls
 * between syllables; silence, steady noise (a fan) and tones do not, and neither does the slow
 * fade a browser's noise suppression or gain control applies as it settles, so they score close
 * to zero. The first half second is not counted: that is when the browser's processing settles,
 * and it can drop loud background noise by 30 dB there, which would otherwise look like speech.
 */
export function speechSeconds(samples: Int16Array, rate = DICTATION_SAMPLE_RATE): number {
  const frame = Math.max(1, Math.round(rate * 0.03));
  const levels: number[] = [];
  for (let start = 0; start + frame <= samples.length; start += frame) {
    let sum = 0;
    for (let index = start; index < start + frame; index += 1) {
      const value = (samples[index] ?? 0) / 32_768;
      sum += value * value;
    }
    levels.push(10 * Math.log10(sum / frame + 1e-12));
  }
  if (levels.length === 0) return 0;
  const sorted = [...levels].sort((a, b) => a - b);
  const floor = sorted[Math.floor(sorted.length * 0.1)] ?? -120;
  const reach = Math.max(1, Math.round(0.3 / 0.03));
  const settling = Math.round(SETTLING_SECONDS / 0.03);
  let voiced = 0;
  for (const [index, level] of levels.entries()) {
    if (index < settling || level <= -55 || level <= floor + 10) continue;
    let nearby = level;
    for (let other = Math.max(0, index - reach); other <= Math.min(levels.length - 1, index + reach); other += 1) {
      nearby = Math.min(nearby, levels[other] ?? level);
    }
    if (level > nearby + 10) voiced += 1;
  }
  return (voiced * frame) / rate;
}
