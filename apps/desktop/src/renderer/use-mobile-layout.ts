import { useSyncExternalStore } from "react";

const MOBILE_LAYOUT_QUERY = "(max-width: 760px)";

export function isMobileLayoutViewport(): boolean {
  return window.matchMedia(MOBILE_LAYOUT_QUERY).matches;
}

function subscribe(onChange: () => void): () => void {
  const media = window.matchMedia(MOBILE_LAYOUT_QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

/** Mobile surfaces replace desktop split panes at the shared layout breakpoint. */
export function useMobileLayout(): boolean {
  return useSyncExternalStore(subscribe, isMobileLayoutViewport, () => false);
}
