import { Pin, PinOff } from "lucide-react";
import { AnimatePresence, motion, useIsPresent, useReducedMotion } from "motion/react";
import { createContext, type CSSProperties, type ReactNode, type RefObject, use, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { usePanelFullscreen } from "./panel-fullscreen.js";
import { Button } from "./ui/button.js";

/**
 * A floating island of buttons whose panels ("peeks") grow out of the island itself: one surface
 * morphs from the island's size to island + panel, while the buttons stay exactly where they are.
 * Peeks open on hover (click still works for touch and keyboard) and can be pinned, which docks
 * the island into the layout so the page makes room for it instead of sitting under it.
 *
 * Use {@link usePeekIsland} for state, {@link PeekIsland} for the surface, and
 * {@link PeekIslandButton} for buttons that open a peek.
 */

const PEEK_SPRING = { type: "spring", stiffness: 560, damping: 42, mass: 0.75 } as const;
const HOVER_OPEN_MS = 90;
const HOVER_CLOSE_MS = 220;

export interface PeekIslandState<T extends string> {
  readonly peek: T | undefined;
  readonly pinned: boolean;
  readonly rootRef: RefObject<HTMLElement | null>;
  /** Open a peek now (click, keyboard, or something outside asking for it). */
  open(next: T): void;
  /** Close and unpin. */
  close(): void;
  /** Close and unpin without asking: the leave was already agreed elsewhere. */
  reset(): void;
  /** Close unless pinned: for leaving through a row inside the peek. */
  dismiss(): void;
  /** Open, or close and unpin when it is already the open one. */
  toggle(next: T): void;
  setPinned(pinned: boolean): void;
  /** Open after a short hover; `then` runs when it actually opens. Ignored while pinned. */
  hoverOpen(next: T, then?: () => void): void;
  hoverClose(): void;
  cancelHover(): void;
  /** Ask before the open peek goes away or changes (an unsaved settings page). Runs `leave` when fine. */
  setLeaveGuard(guard: ((leave: () => void) => void) | undefined): void;
}

function readPinned(key: string): string | undefined {
  try { return localStorage.getItem(key) ?? undefined; } catch { return undefined; }
}
function writePinned(key: string, value: string | undefined) {
  try { if (value) localStorage.setItem(key, value); else localStorage.removeItem(key); } catch { /* per-device nicety only */ }
}

export function usePeekIsland<T extends string>({ storageKey, isPeek }: {
  /** Remembers which peek is pinned on this device. */
  storageKey: string;
  isPeek(value: string): value is T;
}): PeekIslandState<T> {
  const restored = useRef<T | undefined>(undefined);
  const [peek, setPeek] = useState<T | undefined>(() => {
    const saved = readPinned(storageKey);
    restored.current = saved !== undefined && isPeek(saved) ? saved : undefined;
    return restored.current;
  });
  const [pinned, setPinnedState] = useState(() => restored.current !== undefined);
  const pinnedRef = useRef(pinned);
  pinnedRef.current = pinned;
  const peekRef = useRef(peek);
  peekRef.current = peek;
  const rootRef = useRef<HTMLElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const leaveGuard = useRef<((leave: () => void) => void) | undefined>(undefined);
  const setLeaveGuard = useCallback((guard: ((leave: () => void) => void) | undefined) => { leaveGuard.current = guard; }, []);
  // Every change away from the open peek passes its guard; opening from nothing never needs it.
  const change = useCallback((next: T | undefined, unpin = false) => {
    if (peekRef.current === next) return;
    const apply = () => { if (unpin) setPinnedState(false); setPeek(next); };
    const guard = leaveGuard.current;
    if (guard && peekRef.current !== undefined) guard(apply); else apply();
  }, []);
  useEffect(() => { writePinned(storageKey, pinned ? peek : undefined); }, [pinned, peek, storageKey]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const cancelHover = useCallback(() => clearTimeout(timer.current), []);
  const open = useCallback((next: T) => { clearTimeout(timer.current); change(next); }, [change]);
  const close = useCallback(() => { clearTimeout(timer.current); if (peekRef.current === undefined) setPinnedState(false); else change(undefined, true); }, [change]);
  const dismiss = useCallback(() => { if (!pinnedRef.current) change(undefined); }, [change]);
  const reset = useCallback(() => { clearTimeout(timer.current); setPinnedState(false); setPeek(undefined); }, []);
  const toggle = useCallback((next: T) => {
    clearTimeout(timer.current);
    if (peekRef.current === next) change(undefined, true); else change(next);
  }, [change]);
  const setPinned = useCallback((next: boolean) => { clearTimeout(timer.current); setPinnedState(next); }, []);
  const hoverOpen = useCallback((next: T, then?: () => void) => {
    clearTimeout(timer.current);
    if (pinnedRef.current) return;
    timer.current = setTimeout(() => { if (peekRef.current !== undefined && leaveGuard.current) return; then?.(); setPeek(next); }, HOVER_OPEN_MS);
  }, []);
  const hoverClose = useCallback(() => {
    clearTimeout(timer.current);
    if (pinnedRef.current) return;
    timer.current = setTimeout(() => {
      const root = rootRef.current;
      if (pinnedRef.current || !root) return;
      // Still over it (an embedded page swallows pointer events), being typed in, or using a
      // menu it opened: stay.
      if (root.dataset.fullscreen || root.matches(":hover")) return;
      // An empty field focused on open (Search) isn't being typed in yet, so it doesn't hold the peek.
      const active = document.activeElement;
      const untouched = (active instanceof HTMLButtonElement && !active.hasAttribute("data-keep-peek-open")) ||
        ((active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) && active.value === "");
      if (active && active !== document.body && root.contains(active) && !untouched) return;
      if (document.querySelector('[role="menu"], [role="dialog"][data-open]')) return;
      if (leaveGuard.current) return;
      setPeek(undefined);
    }, HOVER_CLOSE_MS);
  }, []);

  // A floating peek closes on an outside press or Escape; a pinned one stays put.
  useEffect(() => {
    if (!peek || pinned) return;
    const onPointer = (event: MouseEvent) => {
      const target = event.target as Element | null;
      // Menus and dialogs opened from inside the peek render elsewhere; they are not "outside".
      if (!target || rootRef.current?.contains(target)) return;
      const popup = target.closest("[data-base-ui-portal], [role=menu], [role=dialog], [role=listbox]");
      if (popup && !popup.matches(".peek-island-panel") && !popup.contains(rootRef.current)) return;
      cancelHover();
      change(undefined);
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !event.defaultPrevented && !rootRef.current?.dataset.fullscreen) change(undefined); };
    // Transcript controls can stop bubbling. Capture before them; a keyboard click has no press.
    const onClick = (event: MouseEvent) => { if (event.detail === 0) onPointer(event); };
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [peek, pinned, change, cancelHover]);

  return useMemo(() => ({ peek, pinned, rootRef, open, close, reset, dismiss, toggle, setPinned, hoverOpen, hoverClose, cancelHover, setLeaveGuard }),
    [peek, pinned, open, close, reset, dismiss, toggle, setPinned, hoverOpen, hoverClose, cancelHover, setLeaveGuard]);
}

/**
 * Phones: an island raised by a composer button goes away on an outside press or Escape, and
 * folds its open peek when it does, so it always comes back as just its buttons.
 */
export function usePhoneIslandReveal<T extends string>(state: PeekIslandState<T>, enabled: boolean, revealed: boolean, setRevealed: (open: boolean) => void) {
  const { reset, rootRef } = state;
  useEffect(() => {
    if (!enabled) return;
    // Putting the island away already passed its guard, so fold the peek without asking again.
    if (!revealed) { reset(); return; }
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (!target || rootRef.current?.contains(target) || target.closest("[data-nav-toggle], [data-base-ui-portal], [role=menu], [role=dialog], [role=listbox]")) return;
      setRevealed(false);
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !event.defaultPrevented && !rootRef.current?.dataset.fullscreen) setRevealed(false); };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("pointerdown", onPointer); document.removeEventListener("keydown", onKey); };
  }, [enabled, revealed, reset, rootRef, setRevealed]);
}

export function PeekIsland<T extends string>({ state, side, label, buttons, children, contentKey, panelId, panelLabel, title, actions, openAction, keepMounted = false, semanticId, testId, id, revealed }: {
  state: PeekIslandState<T>;
  side: "left" | "right";
  label: string;
  buttons: ReactNode;
  /** The open peek's contents. */
  children: ReactNode;
  /** Changing this cross-fades the contents; defaults to the open peek. */
  contentKey?: string;
  /** Distinguish tabs that share a single kept panel. */
  panelId?: string;
  /** The panel's accessible name, and its header title unless `title` is given. */
  panelLabel: string;
  /** Header title; defaults to `panelLabel`. */
  title?: ReactNode;
  /** Header actions, before the pin. Contents can add their own through {@link PeekHeaderActions}. */
  actions?: ReactNode;
  /** A dedicated page replaces the fullscreen toggle. */
  openAction?: ReactNode;
  /** Keep the contents mounted while closed (live pages, unsaved edits). */
  keepMounted?: boolean;
  semanticId?: string;
  testId?: string;
  id?: string;
  /** Phones: the island is hidden until something reveals it (the composer's round button). */
  revealed?: boolean;
}) {
  const { peek, pinned } = state;
  const reduceMotion = useReducedMotion() ?? false;
  const open = peek !== undefined;
  const { fullscreen, toggle, exitFullscreen } = usePanelFullscreen(!openAction && open && revealed !== false ? panelId ?? peek : undefined);
  const buttonsRef = useRef<HTMLDivElement>(null);
  const [base, setBase] = useState({ width: 0, height: 0 });
  const [content, setContent] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = buttonsRef.current;
    if (!element) return;
    const measure = () => setBase({ width: element.offsetWidth, height: element.offsetHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  // The first measured size is applied instantly rather than grown into on page load.
  const settled = useRef(false);
  useEffect(() => { if (base.width) settled.current = true; }, [base.width]);

  const transition = reduceMotion || !settled.current ? { duration: 0 } : PEEK_SPRING;
  // Open, the corners beside the buttons stay round and the panel's far corners are tighter.
  const near = 24, far = 16;
  const corners = (radius: { near: number; far: number }) => side === "left"
    ? { borderTopLeftRadius: radius.near, borderBottomLeftRadius: radius.near, borderTopRightRadius: radius.far, borderBottomRightRadius: radius.far }
    : { borderTopRightRadius: radius.near, borderBottomRightRadius: radius.near, borderTopLeftRadius: radius.far, borderBottomLeftRadius: radius.far };
  const surface = open
    ? { width: base.width + content.width, height: Math.max(base.height, content.height), ...corners({ near, far }) }
    : { width: base.width, height: base.height, ...corners({ near: 22, far: 22 }) };
  const docked = pinned && open;
  // The surface sits 16px off the edge; leave a further 12px before the page.
  const dockInset = 28;
  const mouse = (event: { pointerType: string }) => event.pointerType === "mouse";
  const key = contentKey ?? peek ?? "";
  const panel = (present: boolean) => <PeekPanel key={keepMounted ? "kept" : key} side={side} offset={base.width}
    peek={keepMounted ? key : peek ?? ""} panelLabel={panelLabel} title={title ?? panelLabel} actions={<>{openAction ?? toggle}{actions}</>} open={present} reduceMotion={reduceMotion} onSize={fullscreen ? undefined : setContent}
    pinned={pinned} onPin={state.setPinned} keepMounted={keepMounted}>{children}</PeekPanel>;

  return <>
    {/* Holds the island's room in the layout while pinned, so the page slides aside rather than under. */}
    <motion.div className="peek-island-spacer" aria-hidden="true" initial={false}
      style={{ "--peek-rail-clearance": `${base.width ? base.width + dockInset : 0}px` } as CSSProperties}
      animate={{ width: docked ? surface.width + dockInset : 0 }} transition={transition} />
    <nav ref={state.rootRef} id={id} className="peek-island" aria-label={label} data-side={side} data-open={open} data-pinned={docked} data-fullscreen={fullscreen || undefined}
      onClick={event => {
        if (fullscreen && event.target === event.currentTarget) exitFullscreen();
      }}
      data-revealed={revealed} inert={revealed === false ? true : undefined}
      style={{ "--peek-island-base": `${base.width}px`, "--peek-island-base-height": `${base.height}px` } as CSSProperties}
      data-semantic-id={semanticId} data-testid={testId}
      onPointerEnter={(event) => { if (mouse(event)) state.cancelHover(); }}
      onPointerLeave={(event) => { if (mouse(event) && open && !fullscreen) state.hoverClose(); }}>
      <motion.div className="peek-island-surface" data-open={open} initial={false} animate={surface} transition={transition}>
        {keepMounted ? panel(open) : <AnimatePresence initial={false}>{open ? panel(true) : null}</AnimatePresence>}
      </motion.div>
      <div ref={buttonsRef} className="peek-island-buttons">{buttons}</div>
    </nav>
  </>;
}

/** A peek's contents, inside the morphing surface and revealed as it grows. */
function PeekPanel({ side, offset, peek, panelLabel, title, actions, open, reduceMotion, onSize, pinned, onPin, keepMounted, children }: {
  side: "left" | "right"; offset: number; peek: string; panelLabel: string; title: ReactNode; actions: ReactNode; open: boolean; reduceMotion: boolean;
  onSize?(size: { width: number; height: number }): void; pinned: boolean; onPin(pinned: boolean): void;
  keepMounted: boolean; children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [slot, setSlot] = useState<HTMLSpanElement | null>(null);
  const [titleSlot, setTitleSlot] = useState<HTMLSpanElement | null>(null);
  const present = useIsPresent();
  const measuring = present && (open || keepMounted);
  useLayoutEffect(() => {
    const element = ref.current;
    // The dock spacer must keep its original width while the panel fills the window.
    if (!element || !measuring || !onSize) return;
    const measure = () => onSize({ width: element.offsetWidth, height: element.offsetHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [measuring, onSize]);
  const shown = { opacity: 1, filter: "blur(0px)", transition: { duration: reduceMotion ? 0 : 0.22, delay: reduceMotion ? 0 : 0.06 } };
  const hidden = { opacity: 0, filter: "blur(2px)", transition: { duration: reduceMotion ? 0 : 0.1 } };
  return <motion.div ref={ref} className="peek-island-panel" data-peek={peek} role="dialog" aria-label={panelLabel}
    aria-hidden={!open} inert={!open} style={side === "left" ? { left: offset } : { right: offset }}
    initial={reduceMotion ? false : { opacity: 0, filter: "blur(4px)" }}
    animate={keepMounted && !open ? hidden : shown} exit={hidden}>
    <header className="peek-island-head" data-semantic-id="peek-header">
      <span className="peek-island-title-group"><span className="peek-island-title">{title}</span><span ref={setTitleSlot} className="peek-island-title-slot" /></span>
      <span className="peek-island-actions">
        <span ref={setSlot} className="peek-island-slot" />
        {actions}
        <Button unstyled type="button" className="peek-island-action" data-pinned={pinned} onClick={() => onPin(!pinned)}
          aria-pressed={pinned} aria-label={pinned ? "Unpin" : "Pin open"} title={pinned ? "Unpin" : "Pin open"}>
          {pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}
        </Button>
      </span>
    </header>
    <div className="peek-island-body"><PeekHeaderSlot value={slot}><PeekTitleSlot value={titleSlot}>{children}</PeekTitleSlot></PeekHeaderSlot></div>
  </motion.div>;
}

const PeekTitleSlot = createContext<HTMLElement | null>(null);
export function PeekTitleBadge({ children }: { children: ReactNode }) {
  const slot = use(PeekTitleSlot);
  return slot ? createPortal(children, slot) : null;
}

const PeekHeaderSlot = createContext<HTMLElement | null | undefined>(undefined);

/** True inside a peek; contents use it to drop a heading the peek header already shows. */
export function useInPeek(): boolean { return use(PeekHeaderSlot) !== undefined; }

/**
 * Puts a peek's contents' own actions (a list's "new project", say) into the peek header, beside
 * the pin, instead of a second header row. Outside a peek it renders nothing.
 */
export function PeekHeaderActions({ children }: { children: ReactNode }) {
  const slot = use(PeekHeaderSlot);
  return slot ? createPortal(children, slot) : null;
}

/** A button on the island: hovering peeks, clicking does the button's own thing. With a mouse a
 * click runs `onActivate` (open a page, pin the peek, …); touch and keyboard, which can't hover,
 * use `onClick` to toggle the peek instead. */
export function PeekIslandButton({ label, active, current, pinned, onClick, onActivate, onHover, testId, kind, children }: {
  label: string;
  /** Its peek is the one showing. */
  active: boolean;
  /** It names the page already on screen. */
  current?: boolean;
  pinned: boolean;
  onClick(): void;
  /** A mouse click. Defaults to onClick. */
  onActivate?(): void;
  onHover(): void;
  testId?: string;
  kind?: string;
  children: ReactNode;
}) {
  return <Button unstyled type="button" className="utility-button peek-island-button" data-testid={testId} data-kind={kind}
    onPointerEnter={(event) => { if (event.pointerType === "mouse") onHover(); }}
    onClick={(event) => {
      const mouse = event.detail > 0 && (event.nativeEvent as PointerEvent).pointerType === "mouse";
      if (mouse && onActivate) { onActivate(); return; }
      // A hover already opened it: the click that follows shouldn't immediately close it again.
      if (mouse && active && !pinned) return;
      onClick();
    }}
    // No tooltip: hovering already opens a peek titled with the same name.
    aria-label={label} aria-expanded={active} aria-haspopup="dialog" data-active={active}
    aria-current={current ? "page" : undefined}>{children}</Button>;
}
