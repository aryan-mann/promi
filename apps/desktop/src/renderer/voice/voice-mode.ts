import type { SessionSnapshot } from "@promi/protocol";

import { SpeechSegmenter } from "./speech-text.js";

type TranscriptItem = SessionSnapshot["transcript"][number];

/** What voice mode is doing, as the bar shows it. */
export type VoiceStatus = "ready" | "listening" | "transcribing" | "thinking" | "speaking";

export function voiceStatus(input: {
  readonly recorder: "idle" | "starting" | "recording" | "working";
  readonly turnRunning: boolean;
  readonly speaking: boolean;
}): VoiceStatus {
  if (input.recorder === "starting" || input.recorder === "recording") return "listening";
  if (input.recorder === "working") return "transcribing";
  if (input.speaking) return "speaking";
  if (input.turnRunning) return "thinking";
  return "ready";
}

export type TalkStep = "stop-speech" | "interrupt-turn" | "record";

/**
 * What pressing talk (Space, or the Talk button) does. Speech and the reply in progress stop at
 * once so the user can speak over them; while listening or sending what was heard it does nothing.
 */
export function talkSteps(status: VoiceStatus, turnRunning: boolean): TalkStep[] {
  if (status === "listening" || status === "transcribing") return [];
  return ["stop-speech", ...(turnRunning ? ["interrupt-turn" as const] : []), "record"];
}

/** A press shorter than this on the Talk button is a tap: keep listening until the next tap. */
export const TAP_MS = 350;

/**
 * A Space press shorter than this records nothing: it was a tap, not speech. It still stops
 * speech and the reply, since that happens on press.
 */
export const SPACE_TAP_MS = 300;

export function talkRelease(heldMs: number, source: "key" | "pointer"): "send" | "keep-listening" | "discard" {
  if (source === "key") return heldMs < SPACE_TAP_MS ? "discard" : "send";
  return heldMs < TAP_MS ? "keep-listening" : "send";
}

/** How the user is talking right now: holding Space, holding Talk, or after tapping Talk. */
export type TalkInput = "key" | "hold" | "tap";

/**
 * The bar's status line. On a computer it also says what Space does now: where Space types
 * (a text field, or a message box with text in it), it says how to get Space back.
 */
export function voiceStatusText(input: {
  readonly status: VoiceStatus;
  readonly mobile: boolean;
  readonly spaceTypes: boolean;
  readonly talk: TalkInput | undefined;
}): string {
  const { status, mobile, talk } = input;
  const spaceTypes = input.spaceTypes && !mobile;
  switch (status) {
    case "listening":
      if (mobile || talk === "tap") return mobile ? "Tap to send" : "Listening… click Talk to send";
      return talk === "hold" ? "Listening… let go to send" : "Listening… let go of Space to send";
    case "transcribing": return "Sending what you said…";
    case "thinking":
      if (mobile) return "Thinking…";
      return spaceTypes ? "Thinking… Space is typing; click outside the box to interrupt" : "Thinking… press Space to interrupt";
    case "speaking":
      if (mobile) return "Speaking…";
      return spaceTypes ? "Speaking… Space is typing; click outside the box to interrupt" : "Speaking… press Space to interrupt";
    case "ready":
      if (mobile) return "Hold or tap to talk";
      return spaceTypes ? "Space is typing; click outside the box to talk" : "Hold Space to talk";
  }
}

/**
 * Whether Space should talk rather than type or press something: never in a text field, an
 * editable region, or an open dialog, menu or list. Buttons don't count, so the voice mode button
 * keeps focus without swallowing Space.
 */
export function spaceTalks(target: EventTarget | null): boolean {
  if (!target || typeof (target as Partial<Element>).closest !== "function") return true;
  const element = target as Element;
  // The empty message box talks too: it usually has focus, and a message never starts with a space.
  if (element.matches("[data-testid='composer-input']") && (element as HTMLTextAreaElement).value === "") return true;
  if (element.closest("input, textarea, select, [contenteditable=''], [contenteditable='true'], [contenteditable='plaintext-only']")) return false;
  return !element.closest("[role='dialog'], [role='alertdialog'], [role='menu'], [role='listbox'], [role='combobox'], [role='slider'], [role='textbox']");
}

function assistantText(item: Extract<TranscriptItem, { role: "assistant" }>): string {
  return item.content.flatMap((part) => part.type === "text" ? [part.text] : []).join("\n\n");
}

/**
 * Finds what to say in a chat's transcript as it changes: the assistant's text that arrives after
 * voice mode starts, sentence by sentence, each once. Replies that were already there, and the rest
 * of one the user talked over, are never spoken.
 */
export class ReplyReader {
  private readonly ignored = new Set<string>();
  private readonly segmenters = new Map<string, { segmenter: SpeechSegmenter; done: boolean }>();

  constructor(transcript: readonly TranscriptItem[]) {
    this.ignoreAll(transcript);
  }

  /** Sentences that became complete since the last read, in transcript order. */
  read(transcript: readonly TranscriptItem[]): string[] {
    const out: string[] = [];
    let firstOfReply = false;
    for (const item of transcript) {
      if (item.role === "user") { firstOfReply = true; continue; }
      if (item.role !== "assistant") continue;
      const startsReply = firstOfReply;
      firstOfReply = false;
      if (this.ignored.has(item.id)) continue;
      let entry = this.segmenters.get(item.id);
      if (!entry) {
        entry = { segmenter: new SpeechSegmenter(startsReply), done: false };
        this.segmenters.set(item.id, entry);
      }
      if (entry.done) continue;
      const text = assistantText(item);
      if (item.status === "streaming") out.push(...entry.segmenter.update(text));
      else {
        out.push(...entry.segmenter.finish(text));
        entry.done = true;
      }
    }
    return out;
  }

  /** The user interrupted: say nothing more of anything in the transcript now. */
  ignoreAll(transcript: readonly TranscriptItem[]): void {
    for (const item of transcript) if (item.role === "assistant") this.ignored.add(item.id);
    this.segmenters.clear();
  }
}
