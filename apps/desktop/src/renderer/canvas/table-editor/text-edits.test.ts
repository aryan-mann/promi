import { describe, expect, it } from "vitest";

import type { CanvasFileTextEdit } from "@promi/protocol";

import { diffLines, splitLines, textEdits } from "./text-edits.js";

function apply(text: string, edits: readonly CanvasFileTextEdit[]): string {
  let result = "";
  let position = 0;
  for (const edit of edits) {
    expect(edit.start).toBeGreaterThanOrEqual(position);
    expect(edit.end).toBeGreaterThanOrEqual(edit.start);
    result += text.slice(position, edit.start) + edit.text;
    position = edit.end;
  }
  return result + text.slice(position);
}

/** No lone surrogate, which would be saved as a replacement character. */
function wellFormed(text: string): boolean {
  return !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text);
}

function sent(edits: readonly CanvasFileTextEdit[]): number {
  return edits.reduce((total, edit) => total + edit.text.length, 0);
}

function table(rows: number): string[] {
  return Array.from({ length: rows }, (_, index) => `${index},name ${index},"city, ${index % 97}",${index * 3}\n`);
}

describe("text edits", () => {
  it("sends nothing for the same text and one small edit for a nearby change", () => {
    expect(textEdits("a,b\n1,2\n", "a,b\n1,2\n")).toEqual([]);
    const edits = textEdits("a,b\n1,2\n3,4\n", "a,b\n1,x\n3,4\n");
    expect(edits).toEqual([{ start: 6, end: 7, text: "x" }]);
  });

  it("sends only the changed lines of a large table, wherever they are", () => {
    const rows = table(60_000);
    const before = rows.join("");
    const next = [...rows];
    next[3] = "3,edited,\"city, 3\",9\n";
    next[59_990] = "59990,also edited,x,0\n";
    next.splice(30_000, 1);
    next.splice(40_000, 0, "new,row,here,1\n");
    const after = next.join("");
    const edits = textEdits(before, after);
    expect(apply(before, edits)).toBe(after);
    expect(edits.length).toBeLessThanOrEqual(4);
    expect(sent(edits)).toBeLessThan(200);
  });

  it("handles many scattered in-place edits without a full rewrite", () => {
    const rows = table(30_000);
    const before = rows.join("");
    const next = rows.map((row, index) => (index % 20 === 0 ? `${index},changed\n` : row));
    const after = next.join("");
    const edits = textEdits(before, after);
    expect(apply(before, edits)).toBe(after);
    expect(edits).toHaveLength(1_500);
    expect(sent(edits)).toBeLessThan(after.length / 10);
  });

  it("falls back to one edit when the order of every line changes", () => {
    const rows = table(20_000);
    const before = rows.join("");
    const after = [...rows].reverse().join("");
    const edits = textEdits(before, after);
    expect(edits).toHaveLength(1);
    expect(apply(before, edits)).toBe(after);
  });

  it("never splits a character in two", () => {
    const before = `${"x".repeat(70_000)}\n😀 one\n`;
    const after = `${"x".repeat(70_000)}\n😁 one\n`;
    const edits = textEdits(before, after);
    expect(apply(before, edits)).toBe(after);
    for (const edit of edits) {
      expect(wellFormed(edit.text)).toBe(true);
      expect(wellFormed(before.slice(0, edit.start))).toBe(true);
    }
    expect(textEdits("a😀", "a😁")).toEqual([{ start: 1, end: 3, text: "😁" }]);
  });

  it("round-trips random edits to texts with and without final newlines", () => {
    let seed = 7;
    const random = (limit: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % limit;
    };
    const words = ["a", "b", "\n", "\r\n", "é", "😀", ",", "\"", "line\n"];
    for (let round = 0; round < 300; round += 1) {
      const pieces = Array.from({ length: random(400) + (round % 3 === 0 ? 30_000 : 0) }, () => words[random(words.length)]);
      const before = pieces.join("");
      const changed = [...pieces];
      for (let edit = random(6); edit >= 0; edit -= 1) {
        const at = random(changed.length + 1);
        if (random(2) === 0) changed.splice(at, random(5));
        else changed.splice(at, 0, ...Array.from({ length: random(5) }, () => words[random(words.length)]));
      }
      const after = changed.join("");
      expect(apply(before, textEdits(before, after))).toBe(after);
    }
  });

  it("finds line hunks with Myers and gives up past its step limit", () => {
    expect(diffLines(["a\n", "b\n", "c\n"], ["a\n", "x\n", "c\n", "d\n"], 10)).toEqual([[1, 2, 1, 2], [3, 3, 3, 4]]);
    expect(diffLines(["a\n"], ["a\n"], 10)).toEqual([]);
    expect(diffLines([], ["a\n"], 10)).toEqual([[0, 0, 0, 1]]);
    expect(diffLines(["a\n", "b\n", "c\n"], ["x\n", "y\n", "z\n"], 2)).toBeUndefined();
    expect(splitLines("a\nb\r\nc")).toEqual(["a\n", "b\r\n", "c"]);
  });
});
