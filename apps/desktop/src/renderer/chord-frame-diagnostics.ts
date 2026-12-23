import type { Frame } from "@earendil-works/chord";

// This is a label catalogue, not a substitute for Chord's frame validation.
// Exhaustiveness makes protocol additions visible at typecheck time.
const frameKinds = {
  hello: true, ack: true, hold: true, release: true, shape: true, gone: true,
  call: true, result: true, cancel: true, sub: true, unsub: true, resync: true,
  state: true, ping: true, pong: true, bye: true, root_end: true, invalidate: true,
  prepare: true, vote: true, commit: true, retire: true, abort: true,
} satisfies Record<Frame["t"], true>;

export type ChordFrameDiagnostic = Frame["t"] | "invalid-json" | "unrecognized";

/** Inspect only the public frame discriminant. Never validates or applies remote state. */
export function chordFrameDiagnostic(text: string): ChordFrameDiagnostic {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return "invalid-json";
  }
  if (typeof value !== "object" || value === null || !("t" in value)) return "unrecognized";
  return typeof value.t === "string" && isFrameKind(value.t) ? value.t : "unrecognized";
}

function isFrameKind(value: string): value is Frame["t"] {
  return Object.hasOwn(frameKinds, value);
}
