import type { Conversation, EntryId } from "@promi/runtime/native";
import { bg } from "../../system/product-tools/state.js";
import { AppError } from "../../transport/errors.js";

export function parseDurableMessageId(id: string): { entryId: EntryId; index: number } {
  const match = /^d-(\d+)-(\d+)$/u.exec(id);
  const entryId = Number(match?.[1]), index = Number(match?.[2]);
  if (!Number.isSafeInteger(entryId) || !Number.isSafeInteger(index) || id !== `d-${entryId}-${index}`) {
    throw new AppError("invalid_request", "Invalid transcript message ID");
  }
  // The branch-scoped entry query checks that this wire ID names an actual durable entry.
  return { entryId: entryId as EntryId, index };
}

/** Resolve only within the selected branch. Each consumer checks kind, role and visibility. */
export async function transcriptEntry(chat: Conversation, messageId: string) {
  const { entryId, index } = parseDurableMessageId(messageId);
  const { items } = await chat.entries({ minEntryId: entryId, maxEntryId: entryId }, 1, undefined, bg);
  return { index, entry: items[0]?.id === entryId ? items[0] : undefined };
}
