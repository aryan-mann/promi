import { isJsonValue, type JsonValue } from "@earendil-works/chord";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ToolCall } from "@earendil-works/pi-ai";
import type { AssistantTranscriptItem, TranscriptItem, UserTranscriptItem } from "@promi/protocol";

import { toolUsageHint } from "../models/tool-usage.js";
import { NOTIFICATION_CUSTOM_TYPE, notificationDetails } from "../system/product-tools/notify.js";

/** A host-inserted message, such as an attributed notification, stored alongside model messages. */
export interface PromiCustomMessage {
  role: "custom";
  customType: string;
  content: string | ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[];
  display: boolean;
  details?: unknown;
  timestamp: number;
}

declare module "@earendil-works/pi-agent-core" {
  interface CustomAgentMessages { custom: PromiCustomMessage }
}

export interface TranscriptVisibility {
  /**
   * Exact internal prompts that older Promi versions sent as the first user message of Main Chat.
   * They remain in durable history and model context but are never shown as user bubbles.
   */
  legacyInternalPrompts?: readonly string[];
  hideToolActivity?: boolean;
}



/** Copy plugin-owned payloads into the strict JSON tree required by Chord and CBOR. */
export function presentationJson(value: unknown): JsonValue {
  const serialized = JSON.stringify(value, (_key, item: unknown) =>
    typeof item === "number" && Number.isInteger(item) && !Number.isSafeInteger(item)
      ? String(item)
      : item,
  );
  if (serialized === undefined) return null;
  const result: unknown = JSON.parse(serialized);
  if (!isJsonValue(result)) throw new TypeError("Tool payload is not JSON");
  return result;
}

/** Keep one contiguous newest suffix whose JSON representation fits the wire budget. */
export function boundedJsonArraySuffix<T>(items: readonly T[], maxBytes: number): T[] {
  if (maxBytes < 2) return [];
  let bytes = 2;
  let start = items.length;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const itemBytes = Buffer.byteLength(JSON.stringify([items[index]])) - 2;
    const next = bytes + itemBytes + (start < items.length ? 1 : 0);
    if (next > maxBytes) break;
    bytes = next;
    start = index;
  }
  return items.slice(start);
}

/** Include a reserved ID so history and streaming choose exactly the same byte boundary. */
export function transcriptItemBytes(item: { id: string }): number {
  return Buffer.byteLength(JSON.stringify({ ...item, id: "m-4294967294" }));
}

/** Reserve the same ID budget for durable history and index-addressed live items. */
export function boundedTranscriptSuffix<T extends { id: string }>(
  items: readonly T[],
  maxBytes: number,
): T[] {
  const measured = items.map((item) => ({ ...item, id: "m-4294967294" }));
  const kept = boundedJsonArraySuffix(measured, maxBytes).length;
  return kept === 0 ? [] : items.slice(-kept);
}

export function projectLiveTranscript(
  messages: readonly AgentMessage[],
  turnLimit: number,
  itemLimit: number,
  visibility: TranscriptVisibility = {},
): TranscriptItem[] {
  const items: TranscriptItem[] = [];
  for (
    let index = latestTranscriptStart(messages, turnLimit, itemLimit);
    index < messages.length;
    index += 1
  ) {
    const message = messages[index];
    if (!message) continue;
    const item = visibleTranscriptItem(message, index, messages, visibility);
    if (item) items.push(item);
  }
  if (items.length <= itemLimit) return items;
  return itemLimit > 0 ? items.slice(-itemLimit) : [];
}

function isLegacyInternalPrompt(
  content: UserTranscriptItem["content"],
  index: number,
  messages: readonly AgentMessage[],
  prompts: readonly string[] | undefined,
): boolean {
  if (!prompts?.length) return false;
  const only = content.length === 1 ? content[0] : undefined;
  if (only?.type !== "text" || !prompts.includes(only.text)) return false;
  return !messages.slice(0, index).some((message) => message.role === "user");
}

export function visibleTranscriptItem(
  message: AgentMessage,
  index: number,
  messages: readonly AgentMessage[],
  visibility: TranscriptVisibility = {},
  id = `m-${index}`,
): TranscriptItem | undefined {
  const base = { id, timestamp: message.timestamp };
  if (message.role === "user") {
    const content: UserTranscriptItem["content"] =
      typeof message.content === "string"
        ? [{ type: "text", text: message.content }]
        : message.content.map((part) =>
            part.type === "text"
              ? { type: "text", text: part.text }
              : { type: "image", data: part.data, mimeType: part.mimeType },
          );
    if (isLegacyInternalPrompt(content, index, messages, visibility.legacyInternalPrompts))
      return undefined;
    return { ...base, role: "user", content };
  }
  if (message.role === "assistant") {
    const item = assistantItem(message, id, visibility.hideToolActivity ?? false);
    if (
      visibility.hideToolActivity &&
      item.content.length === 0 &&
      item.status !== "streaming" &&
      !("errorMessage" in item && item.errorMessage)
    )
      return undefined;
    return item;
  }
  if (message.role === "custom") {
    if (!message.display || message.customType !== NOTIFICATION_CUSTOM_TYPE) return undefined;
    const details = notificationDetails(message.details);
    if (!details) return undefined;
    return {
      ...base,
      role: "notification",
      source: details.source,
      title: details.title,
      priority: details.priority,
      content: "",
      ...(details.urgent === undefined ? {} : { urgent: details.urgent }),
      ...(details.notificationId ? { notificationId: details.notificationId } : {}),
      ...(details.project ? { project: details.project } : {}),
      ...(details.parent ? { parent: details.parent } : {}),
    };
  }
  if (message.role !== "toolResult" || visibility.hideToolActivity) return undefined;
  const call = findToolCall(messages, message.toolCallId);
  if (!call) return undefined;
  if (call.name !== message.toolName) throw new TypeError("Tool result does not match its call");
  return {
    ...base,
    role: "tool",
    toolCallId: call.id,
    toolName: call.name,
    input: presentationJson(call.arguments),
    ...toolUsageHint(call),
    content: message.content.map((part) =>
      part.type === "text"
        ? { type: "text", text: part.text }
        : { type: "image", data: part.data, mimeType: part.mimeType },
    ),
    ...(message.details === undefined ? {} : { details: presentationJson(message.details) }),
    ...(message.usage === undefined ? {} : { usage: structuredClone(message.usage) }),
    ...(message.isError
      ? ({ status: "error", isError: true } as const)
      : ({ status: "complete", isError: false } as const)),
  };
}

function assistantItem(
  message: AssistantMessage,
  id: string,
  hideTools: boolean,
): AssistantTranscriptItem {
  const content: AssistantTranscriptItem["content"] = [];
  for (const part of message.content) {
    switch (part.type) {
      case "text":
        content.push({ type: "text", text: part.text });
        break;
      case "thinking":
        content.push({
          type: "thinking",
          thinking: part.thinking,
          ...(part.redacted === undefined ? {} : { redacted: part.redacted }),
        });
        break;
      case "toolCall":
        if (!hideTools)
          content.push({
            type: "toolCall",
            toolCallId: part.id,
            toolName: part.name,
            input: presentationJson(part.arguments),
            ...toolUsageHint(part),
          });
        break;
    }
  }
  const common = {
    id,
    role: "assistant" as const,
    timestamp: message.timestamp,
    content,
    model: { provider: message.provider, id: message.model },
    ...(message.responseModel === undefined ? {} : { responseModel: message.responseModel }),
    ...(message.usage === undefined ? {} : { usage: structuredClone(message.usage) }),
  };
  switch (message.stopReason) {
    case "pending":
      return { ...common, status: "streaming" };
    case "stop":
    case "length":
    case "toolUse":
      return { ...common, status: "complete", stopReason: message.stopReason };
    case "error":
      return {
        ...common,
        status: "error",
        stopReason: "error",
        ...(message.errorMessage === undefined ? {} : { errorMessage: message.errorMessage }),
      };
    case "aborted":
      return {
        ...common,
        status: "aborted",
        stopReason: "aborted",
        ...(message.errorMessage === undefined ? {} : { errorMessage: message.errorMessage }),
      };
    case "deferred":
      return { ...common, status: "streaming" };
  }
}

export function findToolCall(
  messages: readonly AgentMessage[],
  toolCallId: string,
): ToolCall | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== "assistant") continue;
    const call = message.content.find(
      (part): part is ToolCall => part.type === "toolCall" && part.id === toolCallId,
    );
    if (call) return call;
  }
  return undefined;
}

export function latestTranscriptStart(
  messages: readonly AgentMessage[],
  turnLimit: number,
  itemLimit: number,
): number {
  let turns = 0;
  let items = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const role = messages[index]?.role;
    if (role !== "user" && role !== "assistant" && role !== "toolResult") continue;
    items += 1;
    if (role === "user") turns += 1;
    if (turns >= turnLimit || items >= itemLimit) return index;
  }
  return 0;
}
