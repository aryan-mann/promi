import type { Frame } from "@earendil-works/chord";
import { describe, expect, it } from "vitest";
import { chordFrameDiagnostic } from "./chord-frame-diagnostics.js";

describe("Chord frame diagnostic labels (not protocol authority)", () => {
  it("labels public Chord state and result frames without reconstructing transcripts", () => {
    const frames: Frame[] = [
      { t: "state", hold: 1, m: "state", as: "snap", value: { transcript: [] } },
      { t: "state", hold: 1, m: "state", as: "ops", ops: [] },
      { t: "result", id: 2, value: { revision: 3 } },
      { t: "hello", name: "server", kind: "host", codeVersion: 1 },
    ];
    expect(frames.map((frame) => chordFrameDiagnostic(JSON.stringify(frame))))
      .toEqual(["state", "state", "result", "hello"]);
  });

  it.each(["null", "[]", "42", '"state"', '{"t":"future-kind"}', '{"t":"__proto__"}', '{"t":2}'])
    ("does not mislabel unrecognized input %s", (text) => {
      expect(chordFrameDiagnostic(text)).toBe("unrecognized");
    });

  it("keeps malformed JSON out of the timing callback's failure path", () => {
    expect(chordFrameDiagnostic("{broken")).toBe("invalid-json");
  });

  it("explicitly labels only the discriminant, never certifies a valid state payload", () => {
    expect(chordFrameDiagnostic('{"t":"state","value":"not a snapshot"}')).toBe("state");
  });
});
