import { createContext, use, useLayoutEffect, useRef, useState, type PropsWithChildren, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Square } from "lucide-react";
import { useReadAloud } from "../voice/read-aloud.js";
import { ComposerChip } from "./ComposerChip.js";

// Draft controls stay owned by the composer (including its pending state),
// but share one scrolling strip with conversation controls in every layout.
const StripRef = createContext<((node: HTMLDivElement | null) => void) | undefined>(undefined);
const StripTarget = createContext<HTMLDivElement | null>(null);

export function ComposerChipStrip({ children, options }: PropsWithChildren<{ options?: ReactNode }>) {
  const ref = use(StripRef);
  const playback = useReadAloud();
  const showStop = playback?.speaking && !playback.voiceMode;
  return <div className="composer-context-float">
    <div ref={ref} className="composer-top-action" data-testid="composer-context-strip" data-semantic-id="composer-context-strip"
      role="region" aria-label="Conversation connections and actions" tabIndex={0}>
      {children}
    </div>
    {(showStop || options) && <div className="composer-strip-options">
      {showStop && <ComposerChip icon={Square} tone="accent" className="stop-speaking" data-semantic-id="stop-speaking"
        onMouseDown={event => event.preventDefault()} onClick={playback.stop}>Stop speaking</ComposerChip>}
      {options}
    </div>}
  </div>;
}

export function ComposerDraftChips({ children }: PropsWithChildren) {
  const target = use(StripTarget);
  return target && createPortal(children, target);
}

const COMPOSER_HEIGHT_PROPERTY = "--composer-overlay-height";

/**
 * Keeps the transcript's scroll inset aligned with the complete floating composer surface.
 * The surface changes height as attachments, queued messages, and extension UI appear.
 */
export function ComposerOverlay({ children }: PropsWithChildren) {
  const [strip, setStrip] = useState<HTMLDivElement | null>(null);
  const overlayRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const overlay = overlayRef.current;
    const chat = overlay?.parentElement;
    if (!overlay || !chat) return;

    const updateHeight = () => {
      chat.style.setProperty(
        COMPOSER_HEIGHT_PROPERTY,
        `${Math.ceil(overlay.getBoundingClientRect().height)}px`,
      );
    };
    const observer = new ResizeObserver(updateHeight);
    observer.observe(overlay);
    updateHeight();

    return () => {
      observer.disconnect();
      chat.style.removeProperty(COMPOSER_HEIGHT_PROPERTY);
    };
  }, []);

  return (
    <div
      ref={overlayRef}
      className="composer-overlay"
      data-semantic-id="composer-overlay"
    >
      <StripRef value={setStrip}>
        <StripTarget value={strip}>{children}</StripTarget>
      </StripRef>
    </div>
  );
}
