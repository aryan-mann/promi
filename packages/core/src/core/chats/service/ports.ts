import type * as P from "@promi/protocol";
import type { Conversation, ConversationId, Tx } from "@promi/runtime/native";
import type { StoredSession } from "../session-store.js";
import type { NativeProductActor, NativePromiServiceOptions } from "./options.js";

export type ActorRecord = { publicId: string; child: boolean; assertCurrent(): void };
export type ChatIdentity = { publicId: string; identity: string };

/** Shared host operations. Each workflow receives only the ports it calls. */
export interface ChatServicePorts {
  /** Native workflows must use require; only organization and unlink admit page-backed rows. */
  require(id: string): StoredSession;
  requireMetadataRow(id: string): StoredSession;
  resolveTarget(id: string, mode: "observe" | "mutate"): Promise<{ row: StoredSession; conversation: Conversation; historicalReadOnly: boolean }>;
  now(): number;
  changed(...sections: P.CoreStateSection[]): void;
  diagnostic(source: string, message: string): void;
  source(actor: NativeProductActor): Promise<ActorRecord & { row: StoredSession }>;
  assertModel(id: string, ref?: P.ModelRef, effort?: P.ThinkingLevel): P.ModelRef;
  assertSelection(ref: P.ModelRef, effort?: P.ThinkingLevel): void;
  assertNativeModel(tx: Tx, nativeId: ConversationId, publicId: string): Promise<void>;
  assertHistoricalMutationAllowed(id: string): Promise<void>;
  retireObservation(id: string): Promise<void>;
  reconcileRow(id: string, finalCheck?: () => void): Promise<void>;
  onChatRetired(id: string): void;
  computers: { closeChat(id: string): void; waitForStops(): Promise<void> };
  metadata(id: string): NonNullable<ReturnType<NativePromiServiceOptions["store"]["productMetadataFor"]>>;
}
