import type { ReactNode, Ref } from "react";

/**
 * Phones: the row under the field. The sidebar buttons sit at the edges and the message's own
 * actions (attach, voice, sketch) share one pill between them, so the field keeps the full width.
 */
export function MobileComposerBar({ leading, trailing, selectionRef, children }: {
  selectionRef?: Ref<HTMLDivElement>;
  leading?: ReactNode;
  trailing?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="mobile-composer-bar" data-testid="mobile-composer-bar">
      <div className="mobile-composer-bar-side">{leading}</div>
      <div className="mobile-selection-slot" ref={selectionRef} />
      <div className="mobile-composer-pill" role="group" aria-label="Message actions">{children}</div>
      <div className="mobile-composer-bar-side" data-side="end">{trailing}</div>
    </div>
  );
}
