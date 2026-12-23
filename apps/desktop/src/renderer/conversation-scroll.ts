export type GenerationScrollAction = "start" | "finish";

export function generationScrollAction(
  wasStreaming: boolean,
  streaming: boolean,
  userScrolledUp: boolean,
): GenerationScrollAction | undefined {
  if (streaming && !wasStreaming) return "start";
  if (!streaming && wasStreaming && !userScrolledUp) return "finish";
  return undefined;
}

export function movedUpDuringGeneration(
  previousScrollTop: number,
  scrollTop: number,
  streaming: boolean,
): boolean {
  return streaming && scrollTop < previousScrollTop - 1;
}

/** Load before the reader reaches the first rendered message. */
export const HISTORY_LOOKAHEAD_SCREENS = 2;

export function historyLookaheadPx(viewportHeight: number): number {
  return Math.max(0, viewportHeight) * HISTORY_LOOKAHEAD_SCREENS;
}

/** Capture a real row, not scrollHeight (which also includes streaming growth at the bottom). */
export function captureHistoryAnchor(viewport: HTMLElement) {
  const bounds = viewport.getBoundingClientRect();
  const messages = viewport.querySelectorAll<HTMLElement>('[data-slot="message-scroller-content"] > [data-message-id]');
  for (const row of messages) {
    const rect = row.getBoundingClientRect();
    // In the top padding, use the next row even if it's just below the viewport.
    if (rect.bottom > bounds.top) return { row, offset: rect.top - bounds.top, scrollTop: viewport.scrollTop };
  }
  return undefined;
}

export function restoreHistoryAnchor(viewport: HTMLElement, anchor: ReturnType<typeof captureHistoryAnchor>): void {
  if (!anchor || !viewport.contains(anchor.row)) return;
  // The browser or a later user scroll may have already moved us. Do not undo it.
  if (Math.abs(viewport.scrollTop - anchor.scrollTop) > 1) return;
  const delta = anchor.row.getBoundingClientRect().top - viewport.getBoundingClientRect().top - anchor.offset;
  if (Math.abs(delta) > 1) viewport.scrollTop += delta;
}
