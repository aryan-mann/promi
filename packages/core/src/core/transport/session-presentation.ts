/** Ephemeral product authority. Never persist this capability or a transport call context. */
export interface SessionPresentation {
  readonly attachmentId: string;
  readonly sessionId: string;
  assertCurrent(): void;
  attachSession(target: string): Promise<void>;
}
