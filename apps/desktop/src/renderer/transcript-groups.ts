import type { TranscriptItem } from "@promi/protocol";
import type { ConversationMarker } from "@promi/protocol";

export type AssistantWorkItem = Extract<TranscriptItem, { role: "assistant" | "tool" }>;
export type ResponseState = "active" | "historical" | "latest";

export type ResponseIssue =
  | { kind: "stopped"; message: string }
  | { kind: "error"; message: string; details: string; unresolved: boolean };

export type MessageGroup =
  | { kind: "assistant"; id: string; items: AssistantWorkItem[]; startedAt: number }
  | { kind: "user"; id: string; message: Extract<TranscriptItem, { role: "user" }> }
  | { kind: "notification"; id: string; message: Extract<TranscriptItem, { role: "notification" }> };

export type ConversationTimelineEntry =
  | { kind: "group"; id: string; timestamp: number; group: MessageGroup }
  | { kind: "marker"; id: string; timestamp: number; marker: ConversationMarker };

/**
 * Fold protocol-level calls, results, and continuations into the response the user perceives.
 *
 * User messages are the stable response boundary. This keeps tool activity attached to the answer
 * even while Pi appends several protocol items during one agent turn.
 */
export function groupMessages(messages: readonly TranscriptItem[]): MessageGroup[] {
  const groups: MessageGroup[] = [];
  let startedAt: number | undefined;

  for (const message of messages) {
    if (message.role === "user") {
      groups.push({ kind: "user", id: message.id, message });
      startedAt = message.timestamp;
      continue;
    }
    if (message.role === "notification") {
      groups.push({ kind: "notification", id: message.id, message });
      startedAt = undefined;
      continue;
    }

    const previous = groups.at(-1);
    if (previous?.kind === "assistant") {
      previous.items.push(message);
    } else {
      groups.push({
        kind: "assistant",
        id: message.id,
        items: [message],
        startedAt: startedAt ?? message.timestamp,
      });
    }
  }
  return groups;
}

export function conversationTimeline(
  groups: readonly MessageGroup[],
  markers: readonly ConversationMarker[],
): ConversationTimelineEntry[] {
  const replaced = new Set<string>();
  for (const group of groups) {
    if (group.kind === "notification" && group.message.pluginProgressId) replaced.add(group.message.pluginProgressId);
  }
  const entries: ConversationTimelineEntry[] = groups.filter(group => group.kind !== "notification" ||
    !group.message.notificationId || !replaced.has(group.message.notificationId)).map((group) => ({
    kind: "group",
    id: group.id,
    timestamp:
      group.kind === "assistant"
        ? Math.max(group.startedAt, ...group.items.map((item) => item.timestamp))
        : group.message.timestamp,
    group,
  }));
  entries.push(
    ...markers.map((marker) => ({
      kind: "marker" as const,
      id: marker.id,
      timestamp: marker.timestamp,
      marker,
    })),
  );
  return entries.sort((left, right) => left.timestamp - right.timestamp);
}

/** Start index for the latest complete user turns, without orphaning an assistant response. */
export function latestTurnWindowStart(
  groups: readonly MessageGroup[],
  turnLimit: number,
): number {
  if (turnLimit < 1) return groups.length;
  let turns = 0;
  let start = 0;
  for (let index = groups.length - 1; index >= 0; index -= 1) {
    if (groups[index]?.kind !== "user") continue;
    turns += 1;
    start = index;
    if (turns >= turnLimit) return start;
  }
  return 0;
}

/** Compare groups using the item identities preserved by Chord's immutable replica. */
export function sameMessageGroup(left: MessageGroup, right: MessageGroup): boolean {
  if (
    left.kind !== right.kind ||
    left.id !== right.id
  ) {
    return false;
  }
  if (left.kind === "user" && right.kind === "user") {
    return left.message === right.message;
  }
  if (left.kind === "notification" && right.kind === "notification") {
    return left.message === right.message;
  }
  if (left.kind !== "assistant" || right.kind !== "assistant") return false;
  return (
    left.startedAt === right.startedAt &&
    left.items.length === right.items.length &&
    left.items.every((item, index) => item === right.items[index])
  );
}

export function responseDurationSeconds(startedAt: number, endedAt: number): number {
  return Math.max(1, Math.round((endedAt - startedAt) / 1_000));
}

/** Collapse protocol retry failures into one piece of product-facing conversation state. */
export function responseIssue(
  items: readonly AssistantWorkItem[],
  state: ResponseState,
): ResponseIssue | undefined {
  if (state === "active") return undefined;
  // Earlier attempts stay in the transcript, but only the last attempt determines the notice.
  const lastAssistant = items.findLast((item) => item.role === "assistant");
  if (!lastAssistant) return undefined;
  if (
    lastAssistant.status === "aborted" ||
    (lastAssistant.status === "error" &&
      /^(?:AbortError:\s*)?(?:This operation|The operation|The request|Request) was aborted\.?$/i.test(lastAssistant.errorMessage?.trim() ?? ""))
  ) {
    return { kind: "stopped", message: "Our conversation was interrupted." };
  }
  if (lastAssistant.status !== "error") return undefined;
  const details = lastAssistant.errorMessage ?? "";
  const connectionFailure = /fetch failed|network|websocket|connect|socket|econn|enotfound|timed?\s*out/i.test(details);
  const unresolved = state === "latest";
  if (connectionFailure) {
    return {
      kind: "error",
      unresolved,
      message: unresolved
        ? "❗ I lost connection while completing your request. Please try again."
        : "A connection problem interrupted this response.",
      details,
    };
  }
  return {
    kind: "error",
    unresolved,
    message: unresolved ? "Something went wrong. Try again." : "A response was interrupted",
    details,
  };
}

/**
 * The group an unread divider belongs before: the first response with a reply at or after
 * `firstUnreadAt`, moved up past the notifications that prompted it.
 */
export function unreadDividerGroupId(
  groups: readonly MessageGroup[],
  firstUnreadAt: number,
): string | undefined {
  let index = groups.findIndex((group) => group.kind === "assistant" &&
    group.items.some((item) => item.role === "assistant" && item.timestamp >= firstUnreadAt));
  if (index < 0) return undefined;
  while (index > 0 && groups[index - 1]?.kind === "notification") index -= 1;
  return groups[index]?.id;
}
