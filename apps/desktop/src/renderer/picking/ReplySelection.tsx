import { Popover } from "@base-ui/react/popover";
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Copy, MousePointer2 } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem } from "../components/ui/dropdown-menu.js";
import { copyText } from "../clipboard.js";
import { Button } from "../components/ui/button.js";
import { toast } from "../components/ui/toast.js";
import { PickReview } from "./PickReview.js";
import { cancelEdit, canLeavePick, selection, type PickEdit } from "./pick-session.js";
import { selectedPassage, type Passage } from "./reply-target.js";

// contextElement lets the positioner track the transcript (and nested table scrollers).
function useAnchor(block?: HTMLElement, range?: Range) {
  return useMemo(() => range ? { contextElement: block, getBoundingClientRect: () => range.getBoundingClientRect() } : block, [block, range]);
}

export function ReplySelection({ sessionId, onPick, actionSlot, active }: {
  active?: Passage;
  actionSlot?: HTMLDivElement | null;
  sessionId: string; onPick(block: HTMLElement, passage: Passage): void;
}) {
  const [passage, setPassage] = useState<Passage>();
  const [menu, setMenu] = useState<{ passage: Passage; anchor: { getBoundingClientRect(): DOMRect } }>();
  const [touch, setTouch] = useState(() => window.matchMedia("(pointer: coarse)").matches);
  const docked = Boolean(actionSlot) || touch;
  const anchor = useAnchor(passage?.block, passage?.range);
  const actions = useRef<HTMLDivElement>(null);
  const highlighted = useEffectEvent(() => active ?? selectedPassage(sessionId));
  useEffect(() => {
    let dragging = false;
    let secondary: Passage | undefined;
    const update = () => {
      if (!dragging && !selection(sessionId).edit && !actions.current?.contains(document.activeElement)) setPassage(selectedPassage(sessionId));
    };
    const start = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || event.target.closest("[data-pick-ui]")) return;
      // Native selection handles can cancel a pointer sequence and keep changing
      // the range. Leave the controls in place until the selection itself clears.
      const direct = event.pointerType === "touch" || event.pointerType === "pen";
      // WebKit can select the word under a secondary click before contextmenu.
      // Only use a range that was already highlighted when the click began.
      secondary = !direct && (event.button === 2 || event.ctrlKey) ? highlighted() : undefined;
      setTouch(direct);
      if (direct) {
        dragging = false;
        return;
      }
      dragging = event.button === 0 && !event.ctrlKey && Boolean(event.target.closest("[data-pick-message]"));
      setPassage(undefined);
    };
    const end = (event: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      if (event.type !== "pointerup" || event.button !== 0 || event.defaultPrevented) return;
      const current = selectedPassage(sessionId);
      if (current && canLeavePick(sessionId, false)) onPick(current.block, current);
    };
    // Leave right-click outside the selected lines to the browser.
    const context = (event: MouseEvent) => {
      if (event.defaultPrevented || !(event.target instanceof Element) || event.target.closest("[data-pick-ui]")) return;
      const current = secondary;
      secondary = undefined;
      if (!current || !current.block.contains(event.target) || !canLeavePick(sessionId, false)) return;
      const { clientX: x, clientY: y } = event;
      if (!Array.from(current.range.getClientRects()).some(r => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)) return;
      event.preventDefault();
      event.stopPropagation();
      dragging = false;
      setPassage(undefined);
      setMenu({ passage: current, anchor: { getBoundingClientRect: () => new DOMRect(x, y, 0, 0) } });
    };
    document.addEventListener("contextmenu", context, true);
    document.addEventListener("selectionchange", update);
    document.addEventListener("pointerdown", start, true);
    document.addEventListener("pointerup", end, true);
    document.addEventListener("pointercancel", end, true);
    return () => {
      document.removeEventListener("contextmenu", context, true);
      document.removeEventListener("selectionchange", update);
      document.removeEventListener("pointerdown", start, true);
      document.removeEventListener("pointerup", end, true);
      document.removeEventListener("pointercancel", end, true);
    };
  }, [sessionId, onPick]);
  // Reach the actions without moving focus when the selection first appears.
  useEffect(() => {
    if (!passage) return;
    const tab = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== "Tab" || event.shiftKey || !(event.target instanceof Element)) return;
      if (!event.target.contains(passage.block) && !passage.block.contains(event.target)) return;
      actions.current?.querySelector("button")?.focus({ preventScroll: true });
      if (actions.current?.contains(document.activeElement)) event.preventDefault();
    };
    document.addEventListener("keydown", tab);
    return () => document.removeEventListener("keydown", tab);
  }, [passage]);
  const current = menu?.passage ?? (active ? undefined : passage);
  if (!current) return null;
  const dismiss = () => { setMenu(undefined); setPassage(undefined); };
  const copy = () => {
    dismiss();
    void copyText(current.text).catch(() => toast.add({ title: "Could not copy selection", type: "error" }));
  };
  const pick = () => { dismiss(); onPick(current.block, current); };
  if (menu) return <DropdownMenu open onOpenChange={open => { if (!open) dismiss(); }}>
    <DropdownMenuContent anchor={menu.anchor} className="w-max min-w-40" align="start" finalFocus={false} data-pick-ui="selection-menu" aria-label="Selected text">
      <DropdownMenuItem onClick={copy}><Copy />Copy selection</DropdownMenuItem>
      <DropdownMenuItem onClick={pick}><MousePointer2 />Pick</DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>;
  if (docked) {
    const buttons = <div ref={actions} role="group" aria-label="Selected text" data-pick-ui="actions"
      data-semantic-id="reply-selection" className={actionSlot ? "mobile-composer-pill pick-touch-actions" : "pick-touch-actions"}
      onPointerDown={event => event.preventDefault()}>
      <Button type="button" unstyled onClick={pick}><MousePointer2 aria-hidden="true" />Pick</Button>
    </div>;
    return actionSlot ? createPortal(buttons, actionSlot) : buttons;
  }
  return <Popover.Root open onOpenChange={open => { if (!open) setPassage(undefined); }}>
    <Popover.Portal>
      <Popover.Positioner anchor={anchor} positionMethod="fixed" side="top" sideOffset={6} collisionPadding={8}
        collisionAvoidance={{ fallbackAxisSide: "none" }} className="z-50 data-anchor-hidden:invisible">
        <Popover.Popup ref={actions} initialFocus={false} finalFocus={false} aria-label="Selected text" data-pick-ui="actions"
          data-semantic-id="reply-selection" className="pick-float pick-actions" onPointerDown={event => event.preventDefault()}>
          <Button type="button" variant="ghost" size="sm" onClick={copy}>Copy</Button>
          <Button type="button" variant="ghost" size="sm" onClick={pick}>Pick</Button>
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>;
}

export function ReplyEditor({ sessionId, edit, block, passage }: {
  sessionId: string; edit: PickEdit; block: HTMLElement; passage?: Passage;
}) {
  const range = passage?.range;
  const anchor = useAnchor(block, range);
  const popup = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (range && typeof Highlight !== "undefined" && CSS.highlights) {
      const highlight = CSS.highlights.get("promi-pick") ?? new Highlight();
      highlight.add(range);
      CSS.highlights.set("promi-pick", highlight);
      return () => {
        highlight.delete(range);
        if (!highlight.size) CSS.highlights.delete("promi-pick");
      };
    }
    block.dataset.pickActive = "";
    if (!range) block.scrollIntoView({ block: "nearest", inline: "nearest" });
    return () => { delete block.dataset.pickActive; };
  }, [block, range]);
  return <Popover.Root open onOpenChange={(open, details) => {
    if (open) return;
    const current = selection(sessionId);
    const { reason, event } = details;
    const dismiss = reason === "outside-press" && !current.mode && canLeavePick(sessionId, false);
    const escape = reason === "escape-key" && event.target instanceof Node && popup.current?.contains(event.target);
    if (current.edit?.key === edit.key && (dismiss || escape)) cancelEdit(sessionId);
    else { details.cancel(); details.allowPropagation(); }
  }}>
    <Popover.Portal>
      <Popover.Positioner anchor={anchor} positionMethod="fixed" align="start" sideOffset={6} sticky collisionPadding={8}
        collisionAvoidance={{ fallbackAxisSide: "none" }} className="z-50">
        <Popover.Popup ref={popup} initialFocus={false} finalFocus={false} aria-label="Pick selection" className="pick-float pick-note"
          onKeyDownCapture={event => {
            if (!passage || event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.shiftKey ||
                !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "c") return;
            // Focusing the note clears the browser selection. Copy the original
            // untruncated text, but never take over a note's own selection.
            const target = event.target;
            if (target instanceof HTMLTextAreaElement && target.selectionStart !== target.selectionEnd) return;
            if (selection(sessionId).mode || !canLeavePick(sessionId, false)) return;
            event.preventDefault();
            event.stopPropagation();
            void copyText(passage.text).then(() => {
              if (selection(sessionId).edit?.key === edit.key && canLeavePick(sessionId, false)) cancelEdit(sessionId);
            }, () => toast.add({ title: "Could not copy selection", type: "error" }));
          }}>
          <PickReview sessionId={sessionId} edit={edit} placement="reply" />
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>;
}
