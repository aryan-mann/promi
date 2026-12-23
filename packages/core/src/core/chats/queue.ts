import { MAX_SESSION_MESSAGE_CHARS } from "@promi/protocol";
import { createConversationQueue } from "@promi/runtime";
import type { Conversation, Harness, Tx } from "@promi/runtime/native";
import { ready } from "../system/product-tools/state.js";

/** Product identity, history and model authority are required even for receipt retries. */
export function productQueue(engine: Harness, chat: Conversation, publicId: string, identity: string, authorize: (tx: Tx) => void | Promise<void>) {
  const queue = createConversationQueue(engine, chat, {
    kind: "product",
    async authorize(tx) {
      await ready(tx, chat.id, publicId, identity);
      await authorize(tx);
    },
    validateEdit(text) {
      if (!text.trim() || text.length > MAX_SESSION_MESSAGE_CHARS || text.startsWith("/")) {
        throw new Error("Enter bounded ordinary message text, not a command");
      }
    },
    maxCombinedChars: 32 * 1024 * 1024,
  });
  return {
    ...queue,
    async remove(id: string) {
      const outcome = await queue.remove(id);
      if (outcome === "not_found") throw new Error("Queued message no longer exists");
      if (outcome !== "aborted") throw new Error("Queued message already started");
    },
  };
}
