import { describe, expect, it } from "vitest";

import { composerButtonActions, insertText, replaceText, selectionInput, splitComposerActions } from "./apply-result.js";
import { encodeWav, formatDictationTime, microphoneErrorMessage, resampleToDictationRate, toPcm16 } from "./audio.js";
import { formatVocabulary, parseVocabulary } from "./vocabulary.js";

describe("dictation audio", () => {
  it("mixes to mono and resamples to 16 kHz", () => {
    const left = Float32Array.from({ length: 48_000 }, () => 0.5);
    const right = Float32Array.from({ length: 48_000 }, () => -0.1);
    const mono = resampleToDictationRate([left, right], 48_000);
    expect(mono).toHaveLength(16_000);
    expect(mono[100]).toBeCloseTo(0.2, 5);
    expect(resampleToDictationRate([Float32Array.from({ length: 44_100 }, () => 0.25)], 44_100)).toHaveLength(16_000);
    expect(resampleToDictationRate([Float32Array.from({ length: 8_000 }, () => 0.25)], 8_000)).toHaveLength(16_000);
    expect(resampleToDictationRate([], 48_000)).toHaveLength(0);
  });

  it("clips to 16-bit PCM", () => {
    expect([...toPcm16(Float32Array.from([0, 1, -1, 2, -2, 0.5]))]).toEqual([0, 32_767, -32_768, 32_767, -32_768, 16_384]);
  });

  it("writes a mono 16-bit PCM WAV header", () => {
    const bytes = encodeWav(Int16Array.from([1, -2, 3]));
    const view = new DataView(bytes.buffer);
    const text = (offset: number) => String.fromCharCode(...bytes.slice(offset, offset + 4));
    expect([text(0), text(8), text(12), text(36)]).toEqual(["RIFF", "WAVE", "fmt ", "data"]);
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(6);
    expect(view.getInt16(46, true)).toBe(-2);
    expect(bytes).toHaveLength(50);
  });
});

describe("applying an action's text", () => {
  it("goes at the caret with single spaces around it", () => {
    expect(insertText("", { start: 0, end: 0 }, " Hello there. ")).toEqual({ text: "Hello there.", caret: 12 });
    expect(insertText("Say", { start: 3, end: 3 }, "hello")).toEqual({ text: "Say hello", caret: 9 });
    expect(insertText("Say ", { start: 4, end: 4 }, "hello")).toEqual({ text: "Say hello", caret: 9 });
    expect(insertText("Start end", { start: 5, end: 5 }, "middle")).toEqual({ text: "Start middle end", caret: 12 });
    expect(insertText("Hi .", { start: 2, end: 3 }, "there")).toEqual({ text: "Hi there.", caret: 8 });
  });

  it("replaces a selection and ignores empty text", () => {
    expect(insertText("one two three", { start: 4, end: 7 }, "2")).toEqual({ text: "one 2 three", caret: 5 });
    expect(insertText("keep", { start: 1, end: 1 }, "  ")).toEqual({ text: "keep", caret: 1 });
    expect(insertText("short", { start: 50, end: 80 }, "more")).toEqual({ text: "short more", caret: 10 });
  });
});

describe("replacing and selecting", () => {
  it("replaces the selection, or everything when nothing is selected", () => {
    expect(replaceText({ text: "one two three", selectionStart: 4, selectionEnd: 7 }, "TWO")).toEqual({ text: "one TWO three", caret: 7 });
    expect(replaceText({ text: "one two", selectionStart: 3, selectionEnd: 3 }, "new")).toEqual({ text: "new", caret: 3 });
    expect(selectionInput({ text: "one two three", selectionStart: 4, selectionEnd: 7 })).toBe("two");
    expect(selectionInput({ text: "all of it", selectionStart: 2, selectionEnd: 2 })).toBe("all of it");
  });

  it("gives audio actions no button of their own, since voice mode uses them", () => {
    const actions = [{ id: "dictate", input: "audio" }, { id: "tidy", input: "selection" }, { id: "photo", input: "image" }] as const;
    expect(composerButtonActions(actions).map((action) => action.id)).toEqual(["tidy", "photo"]);
  });

  it("keeps two buttons on a phone and three on a wider screen, then a menu", () => {
    const actions = ["a", "b", "c", "d"].map((id) => ({ plugin: "p", id }));
    expect(splitComposerActions(actions.slice(0, 2), true)).toEqual({ inline: actions.slice(0, 2), overflow: [] });
    expect(splitComposerActions(actions.slice(0, 3), true)).toEqual({ inline: actions.slice(0, 1), overflow: actions.slice(1, 3) });
    expect(splitComposerActions(actions.slice(0, 3), false)).toEqual({ inline: actions.slice(0, 3), overflow: [] });
    expect(splitComposerActions(actions, false)).toEqual({ inline: actions.slice(0, 2), overflow: actions.slice(2) });
  });
});

describe("dictation messages", () => {
  it("formats the timer", () => {
    expect(formatDictationTime(0)).toBe("0:00");
    expect(formatDictationTime(9.9)).toBe("0:09");
    expect(formatDictationTime(299)).toBe("4:59");
  });

  it("explains microphone failures plainly", () => {
    expect(microphoneErrorMessage(new DOMException("denied", "NotAllowedError"))).toMatch(/blocked/);
    expect(microphoneErrorMessage(new DOMException("none", "NotFoundError"))).toBe("No microphone was found.");
    expect(microphoneErrorMessage(new DOMException("busy", "NotReadableError"))).toMatch(/busy/);
  });
});

describe("dictation vocabulary", () => {
  it("round-trips one word per line with what it sounds like", () => {
    const hints = parseVocabulary("Supercomb = super comb, super-comb, super comb\n\n  Promi  \npromi = dup\nA = b = c");
    expect(hints).toEqual([
      { text: "Supercomb", soundsLike: ["super comb", "super-comb"] },
      { text: "Promi", soundsLike: [] },
      { text: "A", soundsLike: ["b = c"] },
    ]);
    expect(formatVocabulary(hints)).toBe("Supercomb = super comb, super-comb\nPromi\nA = b = c");
  });
});
