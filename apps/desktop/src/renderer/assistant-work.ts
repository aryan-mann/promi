import type { PromiUiNode, TranscriptItem } from "@promi/protocol";
import { promiUiNodeSchema, uiToolInputSchema } from "@promi/protocol";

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

type DisplayBlock = { kind: "display"; id: string; timestamp: number; node: PromiUiNode };

// Chord retains immutable call parts between deltas. Keep the validated node (including app
// inputs) stable too: a fresh schema clone on every text delta would reload a mounted frame.
const displays = new WeakMap<ToolWorkEntry["content"], PromiUiNode | null>();

function presentedNode(call: ToolWorkEntry["content"], result: ToolItem): PromiUiNode | null {
  // Do not unwrap discovery gateways or infer success from tool output text. Only a direct
  // completed presentation belongs in the answer. List/describe aren't display nodes.
  if (call.toolName !== "promi_ui" || result.toolName !== "promi_ui" || result.status !== "complete") return null;
  const receipt = result.details;
  if (!receipt || typeof receipt !== "object" || Array.isArray(receipt) || receipt.presented !== true) return null;
  const cached = displays.get(call);
  if (cached !== undefined) return cached;
  const parsed = promiUiNodeSchema.safeParse(call.input);
  const node = parsed.success ? parsed.data : null;
  displays.set(call, node);
  return node;
}

export type AssistantRenderBlock =
  | DisplayBlock
  | {
      kind: "text";
      id: string;
      messageId: string;
      parts: AssistantTextContent[];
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
    usageHint: entry.content.usageHint ?? entry.result?.usageHint,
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
  | DisplayBlock
  | {
      kind: "text";
      id: string;
      messageId: string;
      timestamp: number;
      parts: AssistantTextContent[];
    }
  | { kind: "ui"; id: string; timestamp: number; entry: ToolWorkEntry }
  | { kind: "typing"; id: string };

/**
 * Hide reasoning and tool work, keeping text and successful displays in protocol order. Of the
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
  const renderBlocks = collectAssistantRenderBlocks(items);
  for (const block of renderBlocks) {
    if (block.kind === "display") {
      blocks.push(block);
      continue;
    }
    if (block.kind === "text") {
      const parts = block.parts.filter((part) => part.text.trim().length > 0);
      if (parts.length === 0) continue;
      blocks.push({
        kind: "text",
        id: block.id,
        messageId: block.messageId,
        timestamp: timestamps.get(block.messageId) ?? 0,
        parts,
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
  if (active && !simpleTurnShowsProgress(renderBlocks.at(-1), blocks)) {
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
  latestWork: AssistantRenderBlock | undefined,
  blocks: readonly SimpleTurnBlock[],
): boolean {
  if (!latestWork || latestWork.kind === "display") return false;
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
          });
        }
      } else if (part.type === "thinking" && part.thinking.trim()) {
        appendWork({
          kind: "reasoning",
          id: `${item.id}-reasoning-${index}`,
          text: part.thinking,
        });
      } else if (part.type === "toolCall") {
        const result = results.get(part.toolCallId);
        if (item.status === "complete" && result) {
          const node = presentedNode(part, result);
          if (node) {
            blocks.push({ kind: "display", id: `display-${part.toolCallId}`, timestamp: result.timestamp, node });
            continue;
          }
        }
        appendWork({
          kind: "tool",
          id: part.toolCallId,
          content: part,
          result,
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
 * Visible text and completed displays split the turn into separate spans of work. Adjacent
 * work is already grouped, so the next block, if present, is the next visible boundary.
 */
export function workBlockSpans(
  blocks: readonly AssistantRenderBlock[],
  items: readonly AssistantWorkItem[],
  startedAt: number,
  endedAt: number,
): ReadonlyMap<string, WorkBlockSpan> {
  const messageTimes = new Map(items.map((item) => [item.id, item.timestamp]));
  const visibleTime = (block: AssistantRenderBlock | undefined) =>
    block?.kind === "text" ? messageTimes.get(block.messageId) : block?.kind === "display" ? block.timestamp : undefined;
  const spans = new Map<string, WorkBlockSpan>();
  let cursor = startedAt;
  for (const [index, block] of blocks.entries()) {
    if (block.kind !== "work") {
      cursor = Math.max(cursor, visibleTime(block) ?? cursor);
      continue;
    }
    const end = visibleTime(blocks[index + 1]) ?? endedAt;
    spans.set(block.id, { startedAt: cursor, endedAt: Math.max(cursor, end) });
  }
  return spans;
}

/** Keep only the latest tool visible during active work, until text or a display follows.
 * Earlier commentary does not hide a subsequent tool; empty streaming text is not an answer.
 */
export function latestAssistantToolPreview(
  blocks: readonly AssistantRenderBlock[],
  active: boolean,
): ToolWorkEntry | undefined {
  if (!active) return undefined;
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index];
    if (block?.kind === "display") return undefined;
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
