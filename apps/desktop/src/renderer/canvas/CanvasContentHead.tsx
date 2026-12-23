import type { ReactNode } from "react";

import { PeekHeaderActions, useInPeek } from "../components/PeekIsland.js";

/**
 * A canvas view's title bar: its name on the left, its own actions on the right.
 *
 * Inside a peek the peek header already names the tab, so a second bar would repeat it. There the
 * title is dropped and the actions join the peek header, beside close and pin. Every canvas view
 * uses this instead of its own header, so a view's actions always end up in one bar.
 */
export function CanvasContentHead({ title, className, children }: {
  title: ReactNode;
  /** Extra classes for the standalone header. */
  className?: string;
  /** The view's actions. */
  children?: ReactNode;
}) {
  const inPeek = useInPeek();
  if (inPeek) return children ? <PeekHeaderActions>{children}</PeekHeaderActions> : null;
  return (
    <header className={["canvas-content-head", className].filter(Boolean).join(" ")} data-semantic-id="canvas-content-head">
      {title}
      <div className="canvas-file-actions">{children}</div>
    </header>
  );
}
