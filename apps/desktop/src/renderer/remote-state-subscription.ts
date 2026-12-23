import type { ChatSession, ChatSessionState } from "@promi/client";
import { startTransition } from "react";

const REMOTE_RENDER_BATCH_MS = 50;

/**
 * Collapse protocol bursts into one React update per short display batch.
 *
 * Chord applies every replication operation immediately, so replacing an intermediate state
 * loses no transcript data. A 20fps display cadence stays visually incremental while avoiding a
 * Markdown/layout pass for every token. New messages, work status, phase, and attachment changes
 * flush immediately; only content deltas use a deferred React transition.
 */
export function subscribeToRemoteState(
  remote: Pick<ChatSession, "state" | "subscribe">,
  onState: (state: ChatSessionState) => void,
  onImmediateState?: (state: ChatSessionState) => void,
): () => void {
  let timer: number | undefined;
  let latest: ChatSessionState | undefined;
  let previous = remote.state;
  let subscribing = true;
  const unsubscribe = remote.subscribe((state) => {
    // The caller renders `remote.state` before attaching; ChatSession immediately repeats it.
    if (subscribing) return;
    onImmediateState?.(state);
    const urgent = state.attached !== previous.attached
      || state.snapshot.phase !== previous.snapshot.phase
      || state.transcript.length !== previous.transcript.length
      || state.transcript.at(-1)?.id !== previous.transcript.at(-1)?.id
      || state.snapshot.pendingWork.length !== previous.snapshot.pendingWork.length
      || state.snapshot.pendingWork.some((item, index) => {
        const before = previous.snapshot.pendingWork[index];
        return item.id !== before?.id || item.status !== before.status;
      });
    previous = state;
    if (urgent) {
      if (timer !== undefined) window.clearTimeout(timer);
      timer = undefined;
      latest = undefined;
      onState(state);
      return;
    }
    latest = state;
    if (timer !== undefined) return;
    timer = window.setTimeout(() => {
      timer = undefined;
      const next = latest;
      latest = undefined;
      if (next) startTransition(() => onState(next));
    }, REMOTE_RENDER_BATCH_MS);
  });
  subscribing = false;
  return () => {
    unsubscribe();
    if (timer !== undefined) window.clearTimeout(timer);
  };
}
