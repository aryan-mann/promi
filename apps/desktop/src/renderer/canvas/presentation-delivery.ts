import type { CanvasPresentation } from "@promi/protocol";

/**
 * Decides which presented canvas items a window should open, so each one opens a tab once.
 *
 * The core keeps a chat's presented items while its conversation stays loaded and records when a
 * canvas first showed one (`openedAt`). This page-lifetime record outlives a chat's canvas
 * unmounting on route changes, so a tab the user closed stays closed when they come back.
 *
 * Items that already existed when this window loaded open only if no canvas has shown them yet:
 * reloading or opening a second window does not bring back a tab someone closed, while an item
 * presented when nobody was looking still opens. Items that arrive while this window is open
 * always open here, even when another window showed them first.
 */
export class PresentationDelivery {
  #earlier: ReadonlySet<string> | undefined;
  readonly #handled = new Set<string>();

  /** Remember the items that already existed when this window first saw its activity state. */
  observe(presentations: readonly CanvasPresentation[]): void {
    this.#earlier ??= new Set(presentations.map((presentation) => presentation.id));
  }

  /** The chat's items its canvas should open now. Each item is considered at most once. */
  take(sessionId: string, presentations: readonly CanvasPresentation[]): CanvasPresentation[] {
    this.observe(presentations);
    const opening: CanvasPresentation[] = [];
    for (const presentation of presentations) {
      if (presentation.sessionId !== sessionId || this.#handled.has(presentation.id)) continue;
      this.#handled.add(presentation.id);
      // An ended MCP App has nothing left to show.
      if (presentation.closed) continue;
      if (presentation.openedAt !== undefined && this.#earlier?.has(presentation.id)) continue;
      opening.push(presentation);
    }
    return opening;
  }
}

/** One record per page load; reloading the page starts again from the core's `openedAt`. */
export const canvasPresentationDelivery = new PresentationDelivery();
