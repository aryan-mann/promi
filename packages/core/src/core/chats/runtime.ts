import type { CreateChatOptions, ModelRef, SessionMessage, SessionMetadata, SessionSnapshot, ThinkingLevel } from "@promi/protocol";
import type { SnapshotSource } from "../transport/chord-state.js";
import type { SessionPresentation } from "../transport/session-presentation.js";

/** Product conversation capability. Neither execution engine nor its private session API crosses transport. */
export interface ChatRuntime {
  readonly sessionId: string;
  readonly state: SnapshotSource<SessionSnapshot>;
  readonly isDisposed: boolean;
  readonly closed: Promise<void>;
  submitMessage(message: SessionMessage, presentation?: SessionPresentation): Promise<void>;
  steer(input: { text: string }): Promise<void>;
  abort(): Promise<void>;
  setModel(ref: ModelRef): Promise<void>;
  setThinking(level: ThinkingLevel): Promise<void>;
  setModelEffort(ref: ModelRef, level: ThinkingLevel): Promise<void>;
}
export interface ChatLease<R extends ChatRuntime> {
  readonly runtime: R;
  release(): Promise<void>;
}
/** Single product host owns acquisition, metadata and ephemeral presentation capabilities. */
export interface ChatService<R extends ChatRuntime> {
  listSessions(): Promise<SessionMetadata[]>;
  createSession(options: CreateChatOptions): Promise<ChatLease<R>>;
  openSession(id: string): Promise<ChatLease<R>>;
  awaitNativeTarget(id: string): Promise<void>;
  awaitNativeObservation?(id: string): Promise<void>;
  captureNativePresentation(runtime: R, presentation?: SessionPresentation): void;
}
