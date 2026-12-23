import { describe, expect, it } from "vitest";

import { chunkSentence, sentencesToSpeak, sentenceStarts, speakable, SpeechSegmenter, SPOKEN } from "./speech-text.js";

/** Feed `text` one character at a time, as a slow stream would, and collect every sentence. */
function streamed(text: string, step = 1): string[] {
  const segmenter = new SpeechSegmenter(false);
  const out: string[] = [];
  for (let end = step; end < text.length + step; end += step) out.push(...segmenter.update(text.slice(0, Math.min(end, text.length))));
  out.push(...segmenter.finish(text));
  return out;
}

function whole(text: string): string[] {
  return new SpeechSegmenter(false).finish(text);
}

describe("sentence boundaries", () => {
  it("split at sentence ends but not decimals, initials, abbreviations or inside code and links", () => {
    const text = "Version 3.5 is out. Dr. Smith and J. Doe agree, e.g. on this! Run `a. B` or [see. This](https://x.y/z. A) now? Yes.";
    const starts = sentenceStarts(text);
    const sentences = [0, ...starts].map((start, index) => text.slice(start, starts[index] ?? text.length).trim());
    expect(sentences).toEqual([
      "Version 3.5 is out.",
      "Dr. Smith and J. Doe agree, e.g. on this!",
      "Run `a. B` or [see. This](https://x.y/z. A) now?",
      "Yes.",
    ]);
  });

  it("wait for the next character before deciding an ending at the end of the text", () => {
    expect(sentenceStarts("It works.")).toEqual([]);
    expect(sentenceStarts("It works. ")).toEqual([]);
    expect(sentenceStarts("It works. N")).toEqual([10]);
    expect(sentenceStarts("It works.\" Next")).toEqual([11]);
    expect(sentenceStarts("It is approx. ten")).toEqual([]);
  });
});

describe("markdown to speech", () => {
  it("drops formatting and reads links by their label", () => {
    expect(speakable("**Done** — the _tests_ pass, see [the PR](https://github.com/a/b/pull/1).")).toBe("Done, the tests pass, see the PR.");
    expect(speakable("Run `pnpm test` then `useVoiceMode()`.")).toBe("Run pnpm test then useVoiceMode.");
    expect(speakable("I set `const x = { a: 1 }` there.")).toBe(`I set ${SPOKEN.inlineCode} there.`);
  });

  it("turns URLs and long paths into short phrases, and short paths into their name", () => {
    expect(speakable("Open https://example.com/a/b?c=d to check.")).toBe(`Open ${SPOKEN.link} to check.`);
    expect(speakable("Saved to /home/ari/.agents/artifacts/report/plan.md.")).toBe("Saved to plan.md.");
    expect(speakable("Saved to [plan.md](/home/ari/plan.md) and `~/dev/promi/apps/desktop/src/renderer/`.")).toBe("Saved to plan.md and renderer.");
    expect(speakable("Look in /var/tmp/pt/0f3a9c4e-27b1-4d0b-9b11-a8c0f9d1e2b3-really-long-name.")).toBe(`Look in ${SPOKEN.path}.`);
    expect(speakable("See [https://x.dev](https://x.dev).")).toBe(`See ${SPOKEN.link}.`);
  });

  it("reads symbols as words and drops emoji, images and tags", () => {
    expect(speakable("Build → test ≈ 2 min & ship ✅ ![chart](a.png)<br/>")).toBe("Build to test about 2 min and ship");
    expect(speakable("A 3×4 grid, i.e. twelve.")).toBe("A 3 by 4 grid, that is twelve.");
    expect(speakable("✅ 🎉")).toBe("");
    expect(speakable("---")).toBe("");
  });
});

describe("speech segmenter", () => {
  const reply = [
    "## Summary",
    "",
    "The build passed. Two tests were flaky, so I reran them.",
    "",
    "- First, the **splitter**",
    "- Second, the [player](./src/player.ts)",
    "",
    "```ts",
    "const a = 1. B = 2;",
    "```",
    "",
    "| Name | Value |",
    "| --- | --- |",
    "| a | 1 |",
    "",
    "$$",
    "e = mc^2",
    "$$",
    "",
    "<promi:ui version=\"1\" id=\"x\" title=\"Pick\"><html:div>Choose. One</html:div><promi:submit label=\"Go\" /></promi:ui>",
    "",
    "<promi:image src=\"/a.png\" alt=\"A\" />",
    "",
    "That's all. Thanks!",
  ].join("\n");
  const expected = [
    "Summary.",
    "The build passed.",
    "Two tests were flaky, so I reran them.",
    "First, the splitter.",
    "Second, the player.",
    SPOKEN.code,
    SPOKEN.table,
    SPOKEN.formula,
    SPOKEN.view,
    SPOKEN.image,
    "That's all.",
    "Thanks!",
  ];

  it("says each sentence once, with phrases for code, tables, formulas, forms and images", () => {
    expect(whole(reply)).toEqual(expected);
  });

  it("gives the same sentences however the reply streams in", () => {
    for (const step of [1, 2, 3, 7, 16, 40]) expect(streamed(reply, step)).toEqual(expected);
  });

  it("speaks a sentence as soon as the next one starts, before the paragraph ends", () => {
    const segmenter = new SpeechSegmenter(false);
    expect(segmenter.update("The build passed")).toEqual([]);
    expect(segmenter.update("The build passed.")).toEqual([]);
    expect(segmenter.update("The build passed. T")).toEqual(["The build passed."]);
    expect(segmenter.update("The build passed. Two tests")).toEqual([]);
    expect(segmenter.finish("The build passed. Two tests")).toEqual(["Two tests"]);
  });

  it("waits for a code block to close before saying it is on screen, and says it once", () => {
    const segmenter = new SpeechSegmenter(false);
    expect(segmenter.update("Here:\n\n```py\nprint(1)\n")).toEqual(["Here:"]);
    expect(segmenter.update("Here:\n\n```py\nprint(1)\n```\n\n```sh\nls\n```\n")).toEqual([SPOKEN.code]);
    expect(segmenter.finish("Here:\n\n```py\nprint(1)\n```\n\n```sh\nls\n```\n\nDone.")).toEqual(["Done."]);
  });

  it("closes an unfinished block when the message ends, as when it is stopped", () => {
    expect(whole("Look:\n\n```\nunfinished")).toEqual(["Look:", SPOKEN.code]);
    expect(whole("Rows:\n\n| a |\n| - |")).toEqual(["Rows:", SPOKEN.table]);
  });

  it("never repeats itself when the text is rewritten instead of extended", () => {
    const segmenter = new SpeechSegmenter(false);
    expect(segmenter.update("One. Two. Thr")).toEqual(["One.", "Two."]);
    expect(segmenter.update("Something else entirely. Yes")).toEqual([]);
    expect(segmenter.finish("Something else entirely. Yes")).toEqual([]);
  });

  it("keeps the first chunk of a reply short so audio starts sooner", () => {
    const sentence = "Code-powered waits are done and live, and the real test on your Apiary PR woke the chat exactly once.";
    expect(new SpeechSegmenter(true).finish(sentence)).toEqual([
      "Code-powered waits are done and live,",
      "and the real test on your Apiary PR woke the chat exactly once.",
    ]);
    expect(new SpeechSegmenter(false).finish(sentence)).toEqual([sentence]);
  });
});

describe("sentence chunks", () => {
  it("split long sentences at clauses, then spaces, and leave short ones alone", () => {
    expect(chunkSentence("Short one.", true)).toEqual(["Short one."]);
    const long = `${"word ".repeat(60).trim()}, and ${"more ".repeat(30).trim()}.`;
    const chunks = chunkSentence(long, false);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.length <= 240)).toBe(true);
    expect(chunks.join(" ")).toBe(long);
  });
});

describe("sentencesToSpeak", () => {
  it("reads a whole finished reply, skipping code and link addresses", () => {
    const reply = "Sure, here it is. It is **sunny** today.\n\n```ts\nconst x = 1;\n```\n\nSee [the forecast](https://example.com) for more.";
    expect(sentencesToSpeak(reply).join(" ")).toContain("sunny today");
    expect(sentencesToSpeak(reply).join(" ")).not.toContain("const x");
  });

  it("says nothing for an empty reply", () => {
    expect(sentencesToSpeak("")).toEqual([]);
    expect(sentencesToSpeak("   \n")).toEqual([]);
  });
});
