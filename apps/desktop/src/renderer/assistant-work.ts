import type { TranscriptItem } from "@promi/protocol";
import { uiToolInputSchema } from "@promi/protocol";

import {
  normalizeToolActivity,
  type NormalizedToolActivity,
} from "./tool-presentation.js";
import type { AssistantWorkItem } from "./transcript-groups.js";

export type AssistantItem = Extract<TranscriptItem, { role: "assistant" }>;
export type AssistantContent = AssistantItem["content"][number];
type ToolItem = Extract<TranscriptItem, { role: "tool" }>;

export type ReasoningWorkEntry = {
  kind: "reasoning";
  id: string;
  text: string;
};

export type ToolWorkEntry = {
  kind: "tool";
  id: string;
  content: Extract<AssistantContent, { type: "toolCall" }>;
  result: ToolItem | undefined;
  status: AssistantItem["status"];
};

export type WorkEntry = ReasoningWorkEntry | ToolWorkEntry;

type AssistantTextContent = Extract<AssistantContent, { type: "text" }>;

export type AssistantRenderBlock =
  | {
      kind: "text";
      id: string;
      messageId: string;
      parts: AssistantTextContent[];
      answeredMessageUi?: readonly string[];
    }
  | { kind: "work"; id: string; entries: WorkEntry[] };

export type WorkBlock =
  | ReasoningWorkEntry
  | { kind: "tools"; id: string; entries: ToolWorkEntry[] };

/** Normalize direct and tool-discovery calls before any feature-specific rendering branches. */
export function normalizeWorkToolEntry(entry: ToolWorkEntry): NormalizedToolActivity {
  return normalizeToolActivity({
    id: entry.id,
    toolName: entry.content.toolName,
    input: entry.content.input,
    ...(entry.result ? { result: entry.result } : {}),
    assistantStatus: entry.status,
  });
}

/** Ignore empty thinking blocks that would otherwise create a blank transcript row. */
export function shownAssistantContent(message: AssistantItem): AssistantContent[] {
  return message.content.filter(
    (content) => content.type !== "thinking" || content.thinking.trim().length > 0,
  );
}

/** Every assistant item with something to show, including a streaming item that has not produced content yet. */
export function selectAssistantMessages(messages: readonly AssistantItem[]): AssistantItem[] {
  return messages.filter(
    (message) => shownAssistantContent(message).length > 0 || message.status === "streaming",
  );
}

/** What a texting-style turn shows: the model's words, user-facing inline UI, and a typing cue. */
export type SimpleTurnBlock =
  | {
      kind: "text";
      id: string;
      messageId: string;
      timestamp: number;
      parts: AssistantTextContent[];
      answeredMessageUi?: readonly string[];
    }
  | { kind: "ui"; id: string; timestamp: number; entry: ToolWorkEntry }
  | { kind: "typing"; id: string };

/**
 * Hide reasoning and tool work, keeping intermediate and final text in protocol order. Of the
 * inline `ui` tool, only what the user must see stays: display-only HTML, and an interactive HTML
 * form while it awaits an answer. Question forms appear as their own card while pending and leave
 * nothing behind once answered. While the turn is active and the model is neither visibly writing
 * nor waiting on the user, a typing indicator closes the turn.
 */
export function simpleTurnBlocks(
  items: readonly AssistantWorkItem[],
  active: boolean,
): SimpleTurnBlock[] {
  const timestamps = new Map(items.map((item) => [item.id, item.timestamp]));
  const blocks: SimpleTurnBlock[] = [];
  for (const block of collectAssistantRenderBlocks(items)) {
    if (block.kind === "text") {
      const parts = block.parts.filter((part) => part.text.trim().length > 0);
      if (parts.length === 0) continue;
      blocks.push({
        kind: "text",
        id: block.id,
        messageId: block.messageId,
        timestamp: timestamps.get(block.messageId) ?? 0,
        parts,
        ...(block.answeredMessageUi ? { answeredMessageUi: block.answeredMessageUi } : {}),
      });
      continue;
    }
    for (const entry of block.entries) {
      if (entry.kind !== "tool" || !simpleTurnShowsUi(entry)) continue;
      blocks.push({
        kind: "ui",
        id: entry.id,
        timestamp: entry.result?.timestamp ?? timestamps.get(toolCallMessageId(items, entry.id)) ?? 0,
        entry,
      });
    }
  }
  if (active && !simpleTurnShowsProgress(items, blocks)) {
    blocks.push({ kind: "typing", id: "typing" });
  }
  return blocks;
}

function toolCallMessageId(items: readonly AssistantWorkItem[], toolCallId: string): string {
  return items.find((item) => item.role === "assistant" &&
    item.content.some((part) => part.type === "toolCall" && part.toolCallId === toolCallId))?.id ?? "";
}

function simpleTurnShowsUi(entry: ToolWorkEntry): boolean {
  const normalized = normalizeWorkToolEntry(entry);
  if (normalized.toolName !== "ui") return false;
  const input = uiToolInputSchema.safeParse(normalized.input);
  if (!input.success || ("kind" in input.data && input.data.kind === "questions")) return false;
  return input.data.interactive !== true || normalized.status === "in-progress";
}

/** Streaming text, or any inline form awaiting the user, already says what is happening. */
function simpleTurnShowsProgress(
  items: readonly AssistantWorkItem[],
  blocks: readonly SimpleTurnBlock[],
): boolean {
  const latestWork = collectAssistantRenderBlocks(items).at(-1);
  if (!latestWork) return false;
  if (latestWork.kind === "text") {
    const last = blocks.at(-1);
    return last?.kind === "text" && last.id === latestWork.id;
  }
  const latestEntry = latestWork.entries.at(-1);
  if (latestEntry?.kind !== "tool") return false;
  const normalized = normalizeWorkToolEntry(latestEntry);
  return (normalized.toolName === "ui" || normalized.toolName === "ask_questions") && normalized.status === "in-progress";
}

/** Preserve visible text among contiguous reasoning/tool sections in protocol order. */
export function collectAssistantRenderBlocks(
  items: readonly AssistantWorkItem[],
): AssistantRenderBlock[] {
  const results = new Map(
    items
      .filter((item): item is ToolItem => item.role === "tool")
      .map((item) => [item.toolCallId, item]),
  );
  const blocks: AssistantRenderBlock[] = [];

  const appendWork = (entry: WorkEntry) => {
    const previous = blocks.at(-1);
    if (previous?.kind === "work") previous.entries.push(entry);
    else blocks.push({ kind: "work", id: `work-${entry.id}`, entries: [entry] });
  };

  for (const item of items) {
    if (item.role !== "assistant") continue;
    for (const [index, part] of item.content.entries()) {
      if (part.type === "text") {
        const previous = blocks.at(-1);
        if (previous?.kind === "text" && previous.messageId === item.id) {
          previous.parts.push(part);
        } else {
          blocks.push({
            kind: "text",
            id: `${item.id}-text-${index}`,
            messageId: item.id,
            parts: [part],
            ...(item.answeredMessageUi?.length ? { answeredMessageUi: item.answeredMessageUi } : {}),
          });
        }
      } else if (part.type === "thinking" && part.thinking.trim()) {
        appendWork({
          kind: "reasoning",
          id: `${item.id}-reasoning-${index}`,
          text: part.thinking,
        });
      } else if (part.type === "toolCall") {
        appendWork({
          kind: "tool",
          id: part.toolCallId,
          content: part,
          result: results.get(part.toolCallId),
          status: item.status,
        });
      }
    }
  }
  return blocks;
}

export interface WorkBlockSpan {
  readonly startedAt: number;
  readonly endedAt: number;
}

/**
 * Each work block's own time, so "Worked for" differs per block. Text the user can read splits a
 * turn: a work block runs from the turn's start, or from the message that wrote the text before it,
 * until the message that writes the next text, or the turn's end for the last block.
 */
export function workBlockSpans(
  blocks: readonly AssistantRenderBlock[],
  items: readonly AssistantWorkItem[],
  startedAt: number,
  endedAt: number,
): ReadonlyMap<string, WorkBlockSpan> {
  const messageTimes = new Map(items.map((item) => [item.id, item.timestamp]));
  const textTime = (block: AssistantRenderBlock | undefined) =>
    block?.kind === "text" ? messageTimes.get(block.messageId) : undefined;
  const spans = new Map<string, WorkBlockSpan>();
  let cursor = startedAt;
  for (const [index, block] of blocks.entries()) {
    if (block.kind === "text") {
      cursor = Math.max(cursor, textTime(block) ?? cursor);
      continue;
    }
    const next = blocks.slice(index + 1).find((candidate) => candidate.kind === "text");
    const end = textTime(next) ?? endedAt;
    spans.set(block.id, { startedAt: cursor, endedAt: Math.max(cursor, end) });
  }
  return spans;
}

/** Keep only the latest tool visible during active work, until text follows that work.
 * Earlier commentary does not hide a subsequent tool; empty streaming text is not an answer.
 */
export function latestAssistantToolPreview(
  blocks: readonly AssistantRenderBlock[],
  active: boolean,
): ToolWorkEntry | undefined {
  if (!active) return undefined;
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index];
    if (block?.kind === "text") {
      if (block.parts.some((part) => part.text.trim().length > 0)) return undefined;
    } else if (block?.kind === "work") {
      return block.entries.findLast((entry) => entry.kind === "tool");
    }
  }
  return undefined;
}

/** Collect work alone for callers that do not render visible assistant text. */
export function collectAssistantWork(items: readonly AssistantWorkItem[]): WorkEntry[] {
  return collectAssistantRenderBlocks(items).flatMap((block) =>
    block.kind === "work" ? block.entries : [],
  );
}

/** Group only adjacent calls, so later calls never jump ahead of intervening reasoning. */
export function groupAssistantWork(
  entries: readonly WorkEntry[],
  rendersSeparately: (entry: ToolWorkEntry) => boolean = () => false,
): WorkBlock[] {
  const blocks: WorkBlock[] = [];
  for (const entry of entries) {
    if (entry.kind === "reasoning") {
      blocks.push(entry);
      continue;
    }
    const previous = blocks.at(-1);
    if (
      !rendersSeparately(entry) &&
      previous?.kind === "tools" &&
      previous.entries.every((item) => !rendersSeparately(item))
    ) previous.entries.push(entry);
    else blocks.push({ kind: "tools", id: `tools-${entry.id}`, entries: [entry] });
  }
  return blocks;
}
