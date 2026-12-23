import type { ComposerDraft } from "./composer-draft.js";

export type SessionTransitionTarget =
  | { readonly kind: "open"; readonly sessionId: string }
  | { readonly kind: "create" };

export type SessionTransition =
  | { readonly id: number; readonly kind: "open"; readonly sessionId: string }
  | { readonly id: number; readonly kind: "create" };

/** Fences async navigation side effects even after an attachment transition has settled. */
export class NavigationIntentCoordinator {
  private sequence = 0;

  begin(): number {
    this.sequence += 1;
    return this.sequence;
  }

  current(): number {
    return this.sequence;
  }

  isCurrent(intent: number): boolean {
    return this.sequence === intent;
  }
}

export interface SessionComposerDraft extends ComposerDraft {
  readonly sessionId: string;
}

export function draftForSession(
  draft: SessionComposerDraft | undefined,
  sessionId: string | undefined,
): SessionComposerDraft | undefined {
  return draft?.sessionId === sessionId ? draft : undefined;
}

export function isSessionActionBusy(
  busySessionIds: ReadonlySet<string>,
  activeSessionId: string | undefined,
): boolean {
  return Boolean(activeSessionId && busySessionIds.has(activeSessionId));
}

/** Owns latest-transition-wins identity independently of React render timing. */
export class SessionTransitionCoordinator {
  private sequence = 0;
  private active: SessionTransition | undefined;

  begin(target: SessionTransitionTarget): SessionTransition {
    const id = ++this.sequence;
    this.active = target.kind === "open"
      ? { id, kind: "open", sessionId: target.sessionId }
      : { id, kind: "create" };
    return this.active;
  }

  current(): SessionTransition | undefined {
    return this.active;
  }

  finish(transition: SessionTransition): SessionTransition | undefined {
    if (this.active?.id === transition.id) this.active = undefined;
    return this.active;
  }

  supersede(): undefined {
    this.active = undefined;
    return undefined;
  }

  isCurrent(transition: SessionTransition): boolean {
    return this.active?.id === transition.id;
  }
}

interface SessionAttachmentState {
  readonly transition: SessionTransition | undefined;
  readonly activeSessionId: string | undefined;
  readonly remoteSessionId: string | undefined;
  readonly snapshotSessionId: string | undefined;
}

export function isUtilityChatNavigationDisabled({
  protocolConnected,
  protocolReconnecting,
  creatingChat,
}: {
  readonly protocolConnected: boolean;
  readonly protocolReconnecting: boolean;
  readonly creatingChat: boolean;
}): boolean {
  // Opening an existing chat must not prevent choosing another destination. Attachment
  // readiness still gates its composer; creation and connection ownership remain exclusive.
  return !protocolConnected || protocolReconnecting || creatingChat;
}

export function isActiveSessionSubmitPending(
  pendingSessionIds: ReadonlySet<string>,
  activeSessionId: string | undefined,
  activeSessionBusy: boolean,
): boolean {
  return Boolean(
    activeSessionId && !activeSessionBusy && pendingSessionIds.has(activeSessionId),
  );
}

/** A transition blocks the active chat only while its matching attachment is unavailable. */
export function isSessionAttachmentPending({
  transition,
  activeSessionId,
  remoteSessionId,
  snapshotSessionId,
}: SessionAttachmentState): boolean {
  if (!transition) return false;
  if (transition.kind === "create") return true;
  if (transition.sessionId !== activeSessionId) return false;
  return remoteSessionId !== activeSessionId || snapshotSessionId !== activeSessionId;
}
