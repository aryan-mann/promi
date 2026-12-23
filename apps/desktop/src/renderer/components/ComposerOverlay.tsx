import { useLayoutEffect, useRef, type PropsWithChildren } from "react";

const COMPOSER_HEIGHT_PROPERTY = "--composer-overlay-height";

/**
 * Keeps the transcript's scroll inset aligned with the complete floating composer surface.
 * The surface changes height as attachments, queued messages, and extension UI appear.
 */
export function ComposerOverlay({ children }: PropsWithChildren) {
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
      {children}
    </div>
  );
}
