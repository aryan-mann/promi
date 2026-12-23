import { defineDoc, type ConversationId } from "@promi/runtime/native";

/** Private host migration journal, not model/task state. Source is an approved immutable
 * OFFLINE snapshot; sourceSessionFile preserves the original product metadata pointer.
 * No import is automatically started, resumed, inferred, or activated by this document. */
export const HistoryImports = defineDoc<{ items: {
  publicId: string; rowIdentity: string; hash: string; selected: string | null;
  source: string; sourceSessionFile: string; bytes: number;
  codec?: "promi-browser-data-v1";
  destinationCwd?: string;
  root: ConversationId; active: ConversationId | null;
  phase: "importing" | "sealed" | "reconciled";
}[] }>({ kind: "promi.product-history-imports", version: 1, scope: "session",
  initial: () => ({ items: [] }), checkpointWhen: () => true });
