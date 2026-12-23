import { MAX_CANVAS_FILE_PATCH_EDITS, type CanvasFileTextEdit } from "@promi/protocol";

/**
 * The changes that turn one text into another, so a large file saves by sending only what changed.
 *
 * Positions count UTF-16 code units in `before`, like the file text the editor was given, and never
 * split a character in two. The result is correct for any pair of texts; it is only small when the
 * changes are, falling back to one edit over the changed middle when they are many or scattered.
 */
export function textEdits(before: string, after: string): CanvasFileTextEdit[] {
  if (before === after) return [];
  let start = commonPrefix(before, after);
  let suffix = commonSuffix(before, after, start);
  if (start > 0 && isHighSurrogate(before.charCodeAt(start - 1))) start -= 1;
  if (suffix > 0 && isLowSurrogate(before.charCodeAt(before.length - suffix))) suffix -= 1;
  const end = before.length - suffix;
  const replacement = after.slice(start, after.length - suffix);
  const whole: CanvasFileTextEdit[] = [{ start, end, text: replacement }];
  if (end - start + replacement.length <= WHOLE_EDIT_CHARS) return whole;

  // Lines keep their line endings, so joined lines and their offsets are exact text.
  const old = splitLines(before.slice(start, end));
  const next = splitLines(replacement);
  const hunks = diffLines(old, next, MAX_LINE_DIFF_STEPS) ?? alignedLines(old, next);
  if (!hunks || hunks.length > MAX_CANVAS_FILE_PATCH_EDITS) return whole;

  const oldOffsets = offsets(old);
  return hunks.map(([oldStart, oldEnd, newStart, newEnd]) => ({
    start: start + (oldOffsets[oldStart] ?? 0),
    end: start + (oldOffsets[oldEnd] ?? 0),
    text: next.slice(newStart, newEnd).join(""),
  }));
}

/** Below this, one edit over the changed middle costs less than working out a finer diff. */
const WHOLE_EDIT_CHARS = 64 * 1024;
/** Myers steps before giving up; each step is one inserted or deleted line. */
const MAX_LINE_DIFF_STEPS = 1_000;
const CHUNK = 4_096;

/** Changed line ranges, as [old start, old end, new start, new end). */
type Hunk = [number, number, number, number];

function commonPrefix(left: string, right: string): number {
  const limit = Math.min(left.length, right.length);
  let index = 0;
  // Comparing whole chunks first keeps a 25 MB text fast; the loop then finds the exact place.
  while (index + CHUNK <= limit && left.slice(index, index + CHUNK) === right.slice(index, index + CHUNK)) {
    index += CHUNK;
  }
  while (index < limit && left.charCodeAt(index) === right.charCodeAt(index)) index += 1;
  return index;
}

function commonSuffix(left: string, right: string, prefix: number): number {
  const limit = Math.min(left.length, right.length) - prefix;
  let length = 0;
  while (
    length + CHUNK <= limit
    && left.slice(left.length - length - CHUNK, left.length - length)
      === right.slice(right.length - length - CHUNK, right.length - length)
  ) {
    length += CHUNK;
  }
  while (
    length < limit
    && left.charCodeAt(left.length - length - 1) === right.charCodeAt(right.length - length - 1)
  ) {
    length += 1;
  }
  return length;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

export function splitLines(text: string): string[] {
  const lines: string[] = [];
  let start = 0;
  for (let index = text.indexOf("\n"); index !== -1; index = text.indexOf("\n", start)) {
    lines.push(text.slice(start, index + 1));
    start = index + 1;
  }
  if (start < text.length) lines.push(text.slice(start));
  return lines;
}

function offsets(lines: readonly string[]): number[] {
  const result = [0];
  let total = 0;
  for (const line of lines) {
    total += line.length;
    result.push(total);
  }
  return result;
}

/** Line-by-line changes when no lines were added or removed, as after editing cells in place. */
function alignedLines(old: readonly string[], next: readonly string[]): Hunk[] | undefined {
  if (old.length !== next.length) return undefined;
  const hunks: Hunk[] = [];
  for (let index = 0; index < old.length; index += 1) {
    if (old[index] === next[index]) continue;
    const last = hunks.at(-1);
    if (last && last[1] === index) {
      last[1] = index + 1;
      last[3] = index + 1;
    } else {
      hunks.push([index, index + 1, index, index + 1]);
    }
  }
  return hunks;
}

/**
 * Myers' shortest edit script over lines, or undefined when more than `maxSteps` lines differ.
 * Unchanged runs between changes are cheap to follow, so a few edits in a long file stay fast.
 */
export function diffLines(old: readonly string[], next: readonly string[], maxSteps: number): Hunk[] | undefined {
  const n = old.length;
  const m = next.length;
  const max = Math.min(maxSteps, n + m);
  const offset = max + 1;
  const frontier = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  for (let step = 0; step <= max; step += 1) {
    // Keep only the diagonals this step can reach; backtracking needs the frontier before it.
    trace.push(frontier.slice(offset - step - 1, offset + step + 2));
    for (let diagonal = -step; diagonal <= step; diagonal += 2) {
      const down = diagonal === -step
        || (diagonal !== step && (frontier[offset + diagonal - 1] ?? 0) < (frontier[offset + diagonal + 1] ?? 0));
      let x = down ? (frontier[offset + diagonal + 1] ?? 0) : (frontier[offset + diagonal - 1] ?? 0) + 1;
      let y = x - diagonal;
      while (x < n && y < m && old[x] === next[y]) {
        x += 1;
        y += 1;
      }
      frontier[offset + diagonal] = x;
      if (x >= n && y >= m) return backtrack(trace, step, diagonal, n, m);
    }
  }
  return undefined;
}

function backtrack(trace: readonly Int32Array[], lastStep: number, lastDiagonal: number, n: number, m: number): Hunk[] {
  // Walk back from the end, recording each unchanged run; the gaps between runs are the hunks.
  const runs: Array<[number, number, number]> = [];
  let x = n;
  let y = m;
  let diagonal = lastDiagonal;
  for (let step = lastStep; step > 0; step -= 1) {
    const before = trace[step] as Int32Array;
    // `before` holds diagonals -step - 1 .. step + 1 of the frontier as it was before this step.
    const at = (k: number): number => before[k + step + 1] ?? 0;
    const down = diagonal === -step || (diagonal !== step && at(diagonal - 1) < at(diagonal + 1));
    const previous = down ? diagonal + 1 : diagonal - 1;
    const startX = down ? at(previous) : at(previous) + 1;
    const startY = startX - diagonal;
    if (x > startX) runs.push([startX, startY, x - startX]);
    x = at(previous);
    y = x - previous;
    diagonal = previous;
  }
  if (x > 0) runs.push([0, 0, x]);
  runs.reverse();

  const hunks: Hunk[] = [];
  let oldAt = 0;
  let newAt = 0;
  for (const [runX, runY, length] of runs) {
    if (runX > oldAt || runY > newAt) hunks.push([oldAt, runX, newAt, runY]);
    oldAt = runX + length;
    newAt = runY + length;
  }
  if (oldAt < n || newAt < m) hunks.push([oldAt, n, newAt, m]);
  return hunks;
}
