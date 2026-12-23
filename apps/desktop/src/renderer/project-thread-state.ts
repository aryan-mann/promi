/** `hidden` marks threads the sidebar currently isn't listing, such as those filtered out by Focus or snoozed. */
export type ThreadState = "working" | "attention" | "idle" | "hidden";

export interface ThreadRingSegment {
  state: ThreadState;
  /** Fraction of the ring where this segment starts, from 12 o'clock clockwise. */
  start: number;
  /** Fraction of the ring this segment covers, before gaps are applied. */
  length: number;
}

const STATE_ORDER: readonly ThreadState[] = ["attention", "working", "idle", "hidden"];
/** Past this many threads, individual segments get too thin to read, so states merge into arcs. */
export const MAX_INDIVIDUAL_SEGMENTS = 12;

export function threadStateCounts(states: readonly ThreadState[]): Record<ThreadState, number> {
  const counts = { working: 0, attention: 0, idle: 0, hidden: 0 };
  for (const state of states) counts[state] += 1;
  return counts;
}

/** Order segments attention → working → idle → hidden so the states that need action lead from the top. */
export function threadRingSegments(states: readonly ThreadState[]): ThreadRingSegment[] {
  const total = states.length;
  if (total === 0) return [];
  const counts = threadStateCounts(states);
  const segments: ThreadRingSegment[] = [];
  let start = 0;
  for (const state of STATE_ORDER) {
    const count = counts[state];
    if (count === 0) continue;
    if (total > MAX_INDIVIDUAL_SEGMENTS) {
      segments.push({ state, start, length: count / total });
      start += count / total;
      continue;
    }
    for (let index = 0; index < count; index += 1) {
      segments.push({ state, start, length: 1 / total });
      start += 1 / total;
    }
  }
  return segments;
}

export function threadStateSummary(states: readonly ThreadState[]): string {
  const total = states.length;
  const counts = threadStateCounts(states);
  if (counts.working === 0 && counts.attention === 0 && counts.hidden === 0) {
    return total === 1 ? "1 thread, idle" : `All ${total} threads idle`;
  }
  const parts = [
    ...(counts.working > 0 ? [`${counts.working} running`] : []),
    ...(counts.attention > 0 ? [`${counts.attention} ${counts.attention === 1 ? "needs" : "need"} you`] : []),
    ...(counts.idle > 0 ? [`${counts.idle} idle`] : []),
    ...(counts.hidden > 0 ? [`${counts.hidden} hidden`] : []),
  ];
  return parts.join(" · ");
}
