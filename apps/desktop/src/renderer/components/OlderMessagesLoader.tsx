import { useEffect, useEffectEvent } from "react";
import { createPortal } from "react-dom";
import { historyLookaheadPx } from "../conversation-scroll.js";
import { Button } from "./ui/button.js";
import { Marker, MarkerContent } from "./ui/marker.js";

export function OlderMessagesLoader({ slot, loading, failed, hasLocal, canFetch, progress, onRequest }: {
  slot: HTMLElement | null;
  loading: boolean;
  failed: boolean;
  hasLocal: boolean;
  canFetch: boolean;
  progress: number;
  onRequest(): void;
}) {
  const reveal = useEffectEvent(onRequest);
  const enabled = hasLocal || (canFetch && !loading && !failed);
  useEffect(() => {
    const viewport = slot?.parentElement;
    if (!enabled || !slot || !viewport || typeof IntersectionObserver === "undefined") return;
    let observer: IntersectionObserver | undefined;
    let requested = false;
    let height = -1;
    const observe = () => {
      if (requested || height === viewport.clientHeight) return;
      height = viewport.clientHeight;
      observer?.disconnect();
      if (height === 0) return;
      const lookahead = historyLookaheadPx(height);
      const current = new IntersectionObserver(entries => {
        if (observer !== current || requested || viewport.scrollTop > lookahead + 1 || !entries.some(entry => entry.isIntersecting)) return;
        requested = true;
        current.disconnect();
        reveal();
      }, { root: viewport, rootMargin: `${lookahead}px 0px 0px 0px` });
      observer = current;
      current.observe(slot);
    };
    observe();
    const resize = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(observe);
    resize?.observe(viewport);
    return () => { const previous = observer; observer = undefined; previous?.disconnect(); resize?.disconnect(); };
    // Each reveal/cursor advance rearms the sentinel after the viewport is anchored.
  }, [canFetch, enabled, hasLocal, loading, progress, slot]);

  if (!slot || (!loading && !(failed && canFetch))) return null;
  // Status floats above the list so showing or hiding it never changes message offsets.
  return createPortal(
    <div className="transcript-earlier" data-semantic-id="earlier-messages">
      {loading ? <Marker role="status" className="thinking"><MarkerContent className="shimmer">Loading earlier messages…</MarkerContent></Marker>
        : failed ? <Button type="button" variant="ghost" size="sm" onClick={onRequest}>Retry loading earlier messages</Button> : null}
    </div>, slot,
  );
}
