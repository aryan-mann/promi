import type { SessionSnapshot } from "@promi/protocol";
import { describe, expect, it } from "vitest";

import { SPOKEN } from "./speech-text.js";
import { ReplyReader, spaceTalks, talkRelease, talkSteps, voiceStatus, voiceStatusText } from "./voice-mode.js";

type Item = SessionSnapshot["transcript"][number];
const model = { provider: "p", id: "m" };
const user = (id: string, text: string): Item => ({ id, timestamp: 1, role: "user", content: [{ type: "text", text }] });
function assistant(id: string, text: string, status: "streaming" | "complete" | "aborted" = "streaming"): Item {
  const content = [{ type: "thinking" as const, thinking: "Hmm. Let me think." }, { type: "text" as const, text }];
  if (status === "streaming") return { id, timestamp: 2, role: "assistant", content, model, status };
  if (status === "aborted") return { id, timestamp: 2, role: "assistant", content, model, status, stopReason: "aborted" };
  return { id, timestamp: 2, role: "assistant", content, model, status, stopReason: "stop" };
}

describe("voice mode status", () => {
  it("shows listening and sending first, then speech, then thinking", () => {
    expect(voiceStatus({ recorder: "recording", turnRunning: true, speaking: true })).toBe("listening");
    expect(voiceStatus({ recorder: "starting", turnRunning: false, speaking: false })).toBe("listening");
    expect(voiceStatus({ recorder: "working", turnRunning: false, speaking: true })).toBe("transcribing");
    expect(voiceStatus({ recorder: "idle", turnRunning: true, speaking: true })).toBe("speaking");
    expect(voiceStatus({ recorder: "idle", turnRunning: true, speaking: false })).toBe("thinking");
    expect(voiceStatus({ recorder: "idle", turnRunning: false, speaking: false })).toBe("ready");
  });
});

describe("talking", () => {
  it("interrupts speech and the reply in progress, then listens", () => {
    expect(talkSteps("speaking", true)).toEqual(["stop-speech", "interrupt-turn", "record"]);
    expect(talkSteps("thinking", true)).toEqual(["stop-speech", "interrupt-turn", "record"]);
    // The reply finished but its last sentences are still playing.
    expect(talkSteps("speaking", false)).toEqual(["stop-speech", "record"]);
    expect(talkSteps("ready", false)).toEqual(["stop-speech", "record"]);
    expect(talkSteps("listening", true)).toEqual([]);
    expect(talkSteps("transcribing", false)).toEqual([]);
  });

  it("sends on release of Space, or of a held Talk button; a Talk tap keeps listening and a Space tap records nothing", () => {
    expect(talkRelease(50, "key")).toBe("discard");
    expect(talkRelease(299, "key")).toBe("discard");
    expect(talkRelease(300, "key")).toBe("send");
    expect(talkRelease(1_200, "pointer")).toBe("send");
    expect(talkRelease(120, "pointer")).toBe("keep-listening");
  });

  it("says what Space does now, and how talking ends", () => {
    const text = (status: Parameters<typeof voiceStatusText>[0]["status"], extra: Partial<Parameters<typeof voiceStatusText>[0]> = {}) =>
      voiceStatusText({ status, mobile: false, spaceTypes: false, talk: undefined, ...extra });
    expect(text("ready")).toBe("Hold Space to talk");
    expect(text("ready", { spaceTypes: true })).toBe("Space is typing; click outside the box to talk");
    expect(text("speaking")).toBe("Speaking… press Space to interrupt");
    expect(text("speaking", { spaceTypes: true })).toBe("Speaking… Space is typing; click outside the box to interrupt");
    expect(text("thinking", { spaceTypes: true })).toBe("Thinking… Space is typing; click outside the box to interrupt");
    expect(text("listening", { talk: "key" })).toBe("Listening… let go of Space to send");
    expect(text("listening", { talk: "hold" })).toBe("Listening… let go to send");
    expect(text("listening", { talk: "tap" })).toBe("Listening… click Talk to send");
    // Phones have no Space key, so their labels stay short.
    expect(text("ready", { mobile: true, spaceTypes: true })).toBe("Hold or tap to talk");
    expect(text("listening", { mobile: true, talk: "hold" })).toBe("Tap to send");
    expect(text("speaking", { mobile: true, spaceTypes: true })).toBe("Speaking…");
  });

  it("leaves Space alone in text fields, editable regions, dialogs and menus", () => {
    const element = (matches: string[], value = "x") => ({
      value,
      matches: (selector: string) => matches.includes("composer") && selector.includes("composer-input"),
      closest: (selector: string) => matches.some((match) => selector.includes(match)) ? {} : null,
    });
    expect(spaceTalks(null)).toBe(true);
    expect(spaceTalks(element([]) as unknown as EventTarget)).toBe(true);
    expect(spaceTalks(element(["textarea"]) as unknown as EventTarget)).toBe(false);
    expect(spaceTalks(element(["contenteditable"]) as unknown as EventTarget)).toBe(false);
    expect(spaceTalks(element(["role='dialog'"]) as unknown as EventTarget)).toBe(false);
    expect(spaceTalks(element(["role='menu'"]) as unknown as EventTarget)).toBe(false);
    // The empty message box talks; once it has text, Space types.
    expect(spaceTalks(element(["composer", "textarea"], "") as unknown as EventTarget)).toBe(true);
    expect(spaceTalks(element(["composer", "textarea"], "Hi") as unknown as EventTarget)).toBe(false);
  });
});

describe("reply reader", () => {
  it("speaks only what arrives after voice mode starts, never thinking, each sentence once", () => {
    const before = [user("u0", "Hi"), assistant("a0", "Old reply. Not spoken.", "complete")];
    const reader = new ReplyReader(before);
    expect(reader.read(before)).toEqual([]);
    const asked = [...before, user("u1", "What changed?")];
    expect(reader.read([...asked, assistant("a1", "The build")])).toEqual([]);
    expect(reader.read([...asked, assistant("a1", "The build passed. Two")])).toEqual(["The build passed."]);
    expect(reader.read([...asked, assistant("a1", "The build passed. Two")])).toEqual([]);
    const done = [...asked, assistant("a1", "The build passed. Two tests failed.\n\n```\nlog\n```", "complete")];
    expect(reader.read(done)).toEqual(["Two tests failed.", SPOKEN.code]);
    expect(reader.read(done)).toEqual([]);
  });

  it("reads text before and after tool calls as one reply, keeping only the first chunk short", () => {
    const reader = new ReplyReader([]);
    const long = "Code-powered waits are done and live, and the real test on your Apiary PR woke the chat exactly once.";
    const transcript = [user("u", "Go"), assistant("a1", long, "complete"), assistant("a2", long, "complete")];
    expect(reader.read(transcript)).toEqual([
      "Code-powered waits are done and live,",
      "and the real test on your Apiary PR woke the chat exactly once.",
      long,
    ]);
  });

  it("drops the rest of a reply the user talked over, even after it is stopped", () => {
    const asked = [user("u", "Go")];
    const reader = new ReplyReader([]);
    expect(reader.read([...asked, assistant("a", "First sentence. Sec")])).toEqual(["First sentence."]);
    reader.ignoreAll([...asked, assistant("a", "First sentence. Sec")]);
    expect(reader.read([...asked, assistant("a", "First sentence. Second sentence.", "aborted")])).toEqual([]);
    expect(reader.read([...asked, assistant("a", "First sentence. Second sentence.", "aborted"), user("u2", "New"), assistant("b", "Fresh.", "complete")])).toEqual(["Fresh."]);
  });
});
