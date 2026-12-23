/**
 * "It's already here": briefly rings a surface the user asked to open when it is already open,
 * so the click visibly lands instead of seeming to do nothing.
 *
 * Mark a surface with `data-flash="<name>"`, then call `flash("<name>")` (or pass the element).
 * Every visible match pulses once; calling again restarts the pulse. Styling lives in
 * `workspace-layout.css` under `[data-flashing]`.
 */
export function flash(target: string | Element | null | undefined): void {
  if (!target || typeof document === "undefined") return;
  const elements = typeof target === "string"
    ? [...document.querySelectorAll<HTMLElement>(`[data-flash="${CSS.escape(target)}"]`)]
    : [target as HTMLElement];
  for (const element of elements) {
    if (!element.isConnected || element.getClientRects().length === 0) continue;
    element.removeAttribute("data-flashing");
    // Force a reflow so a repeat click restarts the animation rather than being swallowed.
    void element.offsetWidth;
    element.setAttribute("data-flashing", "");
    const done = (event: AnimationEvent) => {
      if (event.target !== element) return;
      element.removeAttribute("data-flashing");
      element.removeEventListener("animationend", done);
    };
    element.addEventListener("animationend", done);
  }
}
