import { arrayLength, integerValue, recordValue, searchTerm, stringValue, toolPayload } from "./helpers.js";
import type { ToolActivityStatus, ToolPresentation, ToolResultPresentation } from "./types.js";

export const chatToolPresentations: readonly ToolPresentation[] = [
  {
    id: "threads",
    matches: (toolName) => toolName === "threads",
    groupKey: (input) => stringValue(input.operation) || "unknown",
    shortDescription: (input) => threadsDescription(input),
    longDescription: (input) => threadsDescription(input),
    pluralizedDescription: (count) => `Looked through chats ${count} times`,
  },
  {
    id: "this-thread",
    matches: (toolName) => toolName === "this_thread",
    groupKey: (input) => stringValue(input.operation) || "unknown",
    shortDescription: (input) => thisThreadDescription(input),
    longDescription: (input) => thisThreadDescription(input),
    pluralizedDescription: (count, activities) => activities[0]?.input.operation === "update" ? `Organized ${count} chats` : `${thisThreadDescription(activities[0]?.input ?? {})} ${count} times`,
  },
  {
    id: "threads-read",
    matches: (toolName) => toolName === "threads_read" || toolName === "chats_read",
    groupKey: (input) => stringValue(input.kind) || "unknown",
    shortDescription: (input) => chatsReadDescription(input),
    longDescription: (input) => chatsReadDescription(input),
    pluralizedDescription: (count) => `Read chats ${count} times`,
  },
  {
    id: "threads-write",
    matches: (toolName) => toolName === "threads_write" || toolName === "chats_write",
    groupKey: (input, result) => `${stringValue(input.kind)}:${chatWriteCategory(input)}:${toolPayload(result).updated === false || toolPayload(result).created === false ? "declined" : "changed"}`,
    shortDescription: (input, result, status) => chatsWriteDescription(input, result, status),
    longDescription: (input, result, status) => chatsWriteDescription(input, result, status),
    pluralizedDescription: (count, activities) => {
      const category = chatWriteCategory(activities[0]?.input ?? {});
      if (toolPayload(activities[0]?.result).updated === false || toolPayload(activities[0]?.result).created === false) {
        return `${String(count)} chat changes declined`;
      }
      if (category === "move-to-project") return `Moved ${count} chats to projects`;
      if (category === "remove-from-project") return `Removed ${count} chats from projects`;
      if (category === "information") return `Updated ${count} chats`;
      return `Changed ${count} chats`;
    },
  },
  // Keep legacy names readable in transcripts created before the consolidated API.
  {
    id: "get-chats",
    matches: (toolName) => toolName === "get_chats",
    shortDescription: () => "Checked chats",
    longDescription: () => "Read chat organization details",
    pluralizedDescription: () => "Checked chats",
  },
  {
    id: "create-chats",
    matches: (toolName) => toolName === "create_chats",
    shortDescription: () => "Created chats",
    longDescription: () => "Created organized chats",
    pluralizedDescription: (count) => `Created chats ${count} times`,
  },
  {
    id: "update-chats",
    matches: (toolName) => toolName === "update_chats",
    shortDescription: () => "Updated chats",
    longDescription: () => "Updated chat organization details",
    pluralizedDescription: (count) => `Updated chats ${count} times`,
  },
  {
    id: "chats-send-messages",
    matches: (toolName) => toolName === "chats_send_messages",
    shortDescription: () => "Sent chat messages",
    longDescription: () => "Sent chat messages",
    pluralizedDescription: (count) => `Sent chat messages ${count} times`,
  },
];

export const notifyToolPresentation: ToolPresentation = {
  id: "notify",
  matches: (toolName) => toolName === "notify",
  shortDescription: (input, result) => notificationDescription(input, result),
  longDescription: (input, result) => notificationDescription(input, result),
  pluralizedDescription: (count) => `Notified ${count} chats`,
};

function notificationDescription(input: Readonly<Record<string, unknown>>, result: ToolResultPresentation | undefined): string {
  if (input.to === "new") {
    const title = stringValue(input.title).trim().slice(0, 120);
    return toolPayload(result).created === false ? "Didn't start a new chat" : title ? `Started chat “${title}”` : "Started a new chat";
  }
  const chat = input.to === "parent" ? "the parent chat" : input.to === "project" ? "the project" : chatReference(input.chatId ?? input.chat_id);
  return toolPayload(result).status === "queued" ? `Queued a notification for ${chat}` : `Notified ${chat}`;
}

function threadsDescription(input: Readonly<Record<string, unknown>>): string {
  const query = stringValue(input.query).trim().slice(0, 80);
  const thread = input.conversation_id === undefined ? "" : chatReference(input.conversation_id);
  if (input.operation === "read") return thread ? `Read messages in ${thread}` : "Read chat messages";
  if (input.operation === "search") return thread ? `Searched ${thread} for “${query}”` : `Searched chats for “${query}”`;
  return query ? `Looked for chats about “${query}”` : "Listed chats";
}

function thisThreadDescription(input: Readonly<Record<string, unknown>>): string {
  if (input.operation === "workers") return "Checked background threads";
  if (input.operation === "archive_workers") return "Requested archiving background threads";
  if (input.operation === "restore_workers") return "Requested restoring background threads";
  if (input.operation !== "update") return "Read chat details";
  const changed = ["title", "description", "emoji", "tags", "archived", "project_id", "snooze_seconds", "links"].filter((key) => input[key] !== undefined);
  if (changed.length === 1 && changed[0] === "archived") return input.archived === true ? "Archived the chat" : "Restored the chat";
  if (changed.length === 1 && changed[0] === "links") return "Updated chat links";
  if (changed.length === 1 && changed[0] === "tags") return "Tagged the chat";
  return changed.includes("title") ? `Renamed the chat to “${stringValue(input.title).slice(0, 80)}”` : "Organized the chat";
}

function chatsReadDescription(input: Readonly<Record<string, unknown>>): string {
  if (input.kind === "metadata") {
    if (input.all === true) return "Listed chats";
    const count = arrayLength(input.chat_ids);
    if (count === 1) return "Read chat information";
    if (count > 1) return `Read information for ${String(count)} chats`;
    return "Read current chat information";
  }
  if (input.kind === "search") {
    const term = searchTerm(input);
    return term ? `Searched chats for “${term}”` : "Searched chats";
  }
  const offset = integerValue(input.offset);
  const limit = integerValue(input.limit);
  const source = chatReference(input.chat_id);
  if (offset === undefined && limit === undefined) return `Read messages from ${source}`;
  const start = offset ?? 0;
  const end = start + (limit ?? 50);
  return `Read messages ${String(start)}–${String(end)} from ${source}`;
}

function chatWriteCategory(input: Readonly<Record<string, unknown>>): string {
  if (input.kind !== "update") return stringValue(input.kind) || "unknown";
  const changes = Array.isArray(input.chats) ? input.chats.map(recordValue) : [];
  const moves = changes.filter((chat) => Object.hasOwn(chat, "projectId"));
  if (moves.length === 0) return "information";
  if (moves.length !== changes.length) return "mixed";
  if (moves.every((chat) => chat.projectId === null)) return "remove-from-project";
  if (moves.every((chat) => typeof chat.projectId === "string")) return "move-to-project";
  return "mixed-projects";
}

function chatsWriteDescription(
  input: Readonly<Record<string, unknown>>,
  result: ToolResultPresentation | undefined,
  status: ToolActivityStatus,
): string {
  const payload = toolPayload(result);
  if (input.kind === "create") {
    const chats = Array.isArray(input.chats) ? input.chats : [];
    if (payload.created === false) return "Didn't create chats";
    if (chats.length === 0) return "Created chats";
    const autostartCount = chats.filter((chat) => recordValue(chat).autostart === true).length;
    const projectCount = chats.filter((chat) => typeof recordValue(chat).projectId === "string").length;
    if (chats.length === 1) {
      return projectCount
        ? (autostartCount ? "Created and started a project thread" : "Created a project thread")
        : (autostartCount ? "Created a new autostarting chat" : "Created a new chat");
    }
    const kind = projectCount === chats.length ? "project threads" : "new chats";
    const details = [
      ...(projectCount > 0 && projectCount < chats.length ? [`${String(projectCount)} project ${projectCount === 1 ? "thread" : "threads"}`] : []),
      ...(autostartCount > 0 ? [`${String(autostartCount)} started`] : []),
    ];
    return `Created ${String(chats.length)} ${kind}${details.length ? ` (${details.join(", ")})` : ""}`;
  }
  if (input.kind === "send") {
    const messages = Array.isArray(input.messages) ? input.messages : [];
    if (messages.length === 0) return "Sent chat messages";
    const destinations = [...new Set(
      messages.map((message) => stringValue(recordValue(message).chat_id)).filter(Boolean),
    )];
    const destination = chatReferences(destinations);
    const deliveries = Array.isArray(payload.deliveries) ? payload.deliveries : [];
    const queuedCount = deliveries.filter((item) => recordValue(item).status === "queued").length;
    if (messages.length === 1) {
      return queuedCount ? `Queued a message for ${destination}` : `Sent a message to ${destination}`;
    }
    if (queuedCount === messages.length) return `Queued ${String(messages.length)} messages for ${destination}`;
    return `Sent ${String(messages.length)} messages to ${destination}${queuedCount ? ` (${String(queuedCount)} queued)` : ""}`;
  }
  const count = arrayLength(input.chats);
  const category = chatWriteCategory(input);
  if (payload.updated === false) return category === "information" ? "Chat information unchanged" : "Project move declined";
  if (status === "error") return category === "information" ? "Couldn't update chat information" : "Couldn't change project membership";
  if (category === "move-to-project") return count <= 1 ? "Moved chat to project" : `Moved ${String(count)} chats to projects`;
  if (category === "remove-from-project") return count <= 1 ? "Removed chat from project" : `Removed ${String(count)} chats from projects`;
  if (category === "mixed") {
    const moves = (Array.isArray(input.chats) ? input.chats : [])
      .filter((chat) => Object.hasOwn(recordValue(chat), "projectId")).length;
    return `Updated ${String(count)} chats (${String(moves)} project ${moves === 1 ? "change" : "changes"})`;
  }
  if (category === "mixed-projects") return `Changed project membership for ${String(count)} chats`;
  return count <= 1 ? "Updated chat information" : `Updated information for ${String(count)} chats`;
}

function chatReference(value: unknown): string {
  const id = stringValue(value);
  return id ? `chat ${id.slice(-6)}` : "chat";
}

function chatReferences(ids: readonly string[]): string {
  const references = ids.map((id) => chatReference(id));
  if (references.length === 0) return "chat";
  if (references.length === 1) return references[0] as string;
  if (references.length === 2) return `${references[0]} and ${references[1]}`;
  if (references.length <= 4) {
    return `${references.slice(0, -1).join(", ")}, and ${references.at(-1)}`;
  }
  return `${references.slice(0, 3).join(", ")}, and ${String(references.length - 3)} more chats`;
}
