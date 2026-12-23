/** Every animation of the Promi mascot, with the length of one loop in milliseconds. */
export const PROMI_MODES = {
  idle: 1100,
  thinking: 820,
  reviewing: 1030,
  waiting: 1010,
  "looking-around": 2880,
  facepalm: 1220,
  jumping: 840,
  waving: 700,
  "moving-left": 1060,
  "moving-right": 1060,
} as const satisfies Record<string, number>;

export type PromiMode = keyof typeof PROMI_MODES;

export function promiLoopMs(mode: PromiMode, loops = 1): number {
  return PROMI_MODES[mode] * loops;
}
