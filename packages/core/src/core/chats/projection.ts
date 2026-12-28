import { SystemEntry, CompactionEntry, ResetEntry } from "@promi/runtime/native";
import { conversationExecution, isOrdinaryQueuedMessage, queueItemId as pendingSubmissionId } from "@promi/runtime";
import type { AgentState, ConversationView, EntryRecord, InboxState, LiveState, Message, ToolCall } from "@promi/runtime";
import { chatSnapshotSchema, type SessionSnapshot, type TranscriptItem } from "@promi/protocol";
import { toolUsageHint } from "../models/tool-usage.js";
import { boundedTranscriptSuffix, presentationJson, visibleTranscriptItem } from "./transcript-items.js";

/** Native context control entries are never ordinary transcript messages. */
export function isContextEntry(entry: EntryRecord): boolean {
  return entry.kind === SystemEntry.kind || entry.kind === CompactionEntry.kind || entry.kind === ResetEntry.kind;
}

/** Project committed native entries/documents into the existing renderer contract, not a second agent reducer. */
export function projectDurableConversation(view: ConversationView, metadata: {
  id: string; title: string; cwd: string; createdAt: number; updatedAt: number;
}, revision: number): SessionSnapshot {
  // Durable explicitly documents these typed built-in documents in ConversationView.docs.
  // They are produced/materialized by its own typed document engine, not untrusted transport input.
  const live = view.docs["pi.live"] as Readonly<LiveState> | undefined;
  const agent = view.docs["pi.agent"] as Readonly<AgentState> | undefined;
  const inbox = view.docs["pi.inbox"] as Readonly<InboxState> | undefined;
  const streaming = live?.generation?.message;
  const { messages, transcript } = projectDurableEntries(view.entries, streaming ? {
    message: streaming, id: `d-live-${live.run?.taskId ?? 0}`,
  } : undefined);
  const calls = new Map<string, ToolCall>();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const block of message.content) if (block.type === "toolCall") calls.set(block.id, block);
  }
  for (const slot of [...(live?.tools ?? []), ...(live?.nestedTools ?? [])]) {
    if (slot.status === "done") continue;
    const call = calls.get(slot.callId);
    const input = "arguments" in slot ? slot.arguments : call?.arguments ?? {};
    transcript.push({
      id: `d-tool-${slot.taskId ?? slot.callId}`, timestamp: metadata.updatedAt, role: "tool",
      toolCallId: slot.callId, toolName: slot.name, input: presentationJson(input), ...toolUsageHint(call),
      content: slot.output ? [{ type: "text", text: slot.output }] : [],
      ...(slot.details === undefined ? {} : { details: presentationJson(slot.details) }),
      status: "running", isError: false,
    });
  }
  const { phase } = conversationExecution(live);
  const runFailure = live?.runFailure, compactionFailure = live?.compactionFailure;
  return chatSnapshotSchema.parse({
    id: metadata.id, name: metadata.title, cwd: metadata.cwd, createdAt: metadata.createdAt,
    updatedAt: metadata.updatedAt, revision, phase,
    ...(runFailure ? { runFailure: {
      reason: runFailure.reason.slice(0, 64),
      ...(runFailure.detail ? { detail: runFailure.detail.slice(0, 2_000) } : {}),
    } } : {}),
    ...(compactionFailure?.error ? { compactionFailure: {
      trigger: compactionFailure.trigger.slice(0, 64),
      error: compactionFailure.error.slice(0, 2_000),
    } } : {}),
    model: { provider: agent?.model?.provider ?? "unconfigured", id: agent?.model?.modelId ?? "unconfigured" },
    thinkingLevel: agent?.thinkingLevel ?? "off",
    transcript: boundedTranscriptSuffix(transcript.slice(-160), 4 * 1024 * 1024),
    pendingWork: (inbox?.items ?? []).flatMap((item) => {
      if (!isOrdinaryQueuedMessage(item)) return [];
      const content = typeof item.content === "string" ? [{ type: "text" as const, text: item.content }] : item.content;
      return [{ kind: "message", id: pendingSubmissionId(view.conversation.id, item.id), status: "queued", canEdit: true,
        text: content.filter((block) => block.type === "text").map((block) => block.text).join("\n"),
        imageCount: content.filter((block) => block.type === "image").length }];
    }),
  });
}

/** Project saved entries with their original IDs, independently of the live snapshot budget. */
export function projectDurableEntries(
  entries: readonly EntryRecord[],
  streaming?: { message: Message; id: string },
) {
  const messages: Message[] = [];
  const ids: string[] = [];
  for (const entry of entries) {
    if (isContextEntry(entry)) continue;
    for (const [index, message] of (entry.model ?? []).entries()) {
      if (message.role === "system") continue;
      messages.push(message);
      ids.push(`d-${entry.id}-${index}`);
    }
  }
  if (streaming) { messages.push(streaming.message); ids.push(streaming.id); }
  const transcript: TranscriptItem[] = [];
  for (const [index, message] of messages.entries()) {
    const item = visibleTranscriptItem(message, index, messages, {}, ids[index]);
    if (!item) continue;
    if (item.role === "user" || item.role === "tool") {
      transcript.push({ ...item, content: item.content.map((part, index) => {
        if (part.type !== "image") return part;
        const padding = part.data.endsWith("==") ? 2 : part.data.endsWith("=") ? 1 : 0;
        return { type: "storedImage", index, mimeType: part.mimeType,
          byteLength: Math.floor(part.data.length * 3 / 4) - padding };
      }) });
    } else {
      transcript.push(item);
    }
  }
  return { messages, transcript };
}
