import { Maximize2, Minimize2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "./ui/button.js";

/** Resize the host in place so editors, embedded pages and their focus survive the change. */
export function usePanelFullscreen(panelId: string | undefined) {
  const [expanded, setExpanded] = useState<string>();
  const button = useRef<HTMLButtonElement>(null);
  // A closed or replaced panel must not bring back full screen when reopened.
  if (expanded !== undefined && expanded !== panelId) setExpanded(undefined);
  const fullscreen = expanded !== undefined && expanded === panelId;

  const exitFullscreen = () => {
    setExpanded(undefined);
    button.current?.focus({ preventScroll: true });
  };

  useEffect(() => {
    if (!fullscreen) return;
    const restore = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (event.target instanceof Element && event.target.closest("[data-base-ui-portal]")) return;
      event.preventDefault();
      exitFullscreen();
    };
    document.addEventListener("keydown", restore);
    return () => document.removeEventListener("keydown", restore);
  }, [fullscreen]);

  const toggle = panelId === undefined ? null : (
    <Button
      ref={button}
      unstyled
      type="button"
      className="peek-island-action"
      aria-label={fullscreen ? "Exit full screen" : "Open panel full screen"}
      title={fullscreen ? "Exit full screen" : "Full screen"}
      aria-pressed={fullscreen}
      data-keep-peek-open
      onClick={(event) => {
        // On restore the button moves away from the pointer. Keep a hover-open panel visible.
        event.currentTarget.focus({ preventScroll: true });
        setExpanded(fullscreen ? undefined : panelId);
      }}
    >
      {fullscreen ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
    </Button>
  );
  return { fullscreen, toggle, exitFullscreen };
}
