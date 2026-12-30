import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { PickBadge, PickReview } from "./PickReview.js";
import { ReplyEditor, ReplySelection } from "./ReplySelection.js";
import { cancelEdit, canLeavePick, editPick, openPick, selection, setPickMode, usePicking } from "./pick-session.js";
import { matchingPick, usePicks, type DraftPick, type Excerpt } from "./picks.js";
import { describeReply, findReplyBlock, replyTarget, selectedPassage, type Passage } from "./reply-target.js";

export { findReplyBlock } from "./reply-target.js";

/** Keep React-owned controls separate from Markdown's children, including when a reply streams. */
function ReplySlot({ block, children }: { block: HTMLElement; children: ReactNode }) {
  const [slot, setSlot] = useState<HTMLSpanElement>();
  useLayoutEffect(() => {
    const slot = document.createElement("span");
    slot.dataset.pickSlot = "";
    slot.dataset.pickUi = "slot";
    if (block.matches("table,tr,ol,ul,pre")) (block.closest("table") ?? block).after(slot);
    else block.append(slot);
    setSlot(slot);
    return () => slot.remove();
  }, [block]);
  return slot ? createPortal(children, slot) : null;
}

export function ReplyPicker({ sessionId, actionSlot }: { sessionId: string; actionSlot?: HTMLDivElement | null }) {
  const { mode, edit } = usePicking(sessionId);
  const picks = usePicks(sessionId);
  const source = edit?.source;
  const first = edit?.choices[0];
  const live = useRef<{ first: Excerpt; passage: Passage } | undefined>(undefined);
  const pickPassage = useCallback((block: HTMLElement, passage?: Passage) => {
    const result = describeReply(block, sessionId, passage?.text);
    const first = result?.choices[0];
    if (!result || !first || !canLeavePick(sessionId)) return;
    live.current = passage ? { first, passage } : undefined;
    openPick(sessionId, result.source, result.choices, matchingPick(sessionId, result.source, first));
  }, [sessionId]);
  const [anchors, setAnchors] = useState<{
    byBlock: Map<HTMLElement, DraftPick[]>; active?: HTMLElement; first?: Excerpt; passage?: Passage;
  }>();
  // Resolve against committed Markdown only. In particular, never hide slots to measure
  // innerText during React render or on each edit keystroke.
  useLayoutEffect(() => {
    if (live.current?.first !== first) live.current = undefined;
    if (mode !== "reply" && !source?.startsWith("Assistant reply ")) { setAnchors(undefined); return; }
    const update = () => {
      const byBlock = new Map<HTMLElement, DraftPick[]>();
      for (const pick of mode === "reply" ? picks : []) {
        const block = findReplyBlock(sessionId, pick.source, pick);
        if (block) byBlock.set(block, [...(byBlock.get(block) ?? []), pick]);
      }
      const snapshot = live.current?.passage;
      const passage = snapshot?.block.isConnected && !snapshot.range.collapsed ? snapshot : undefined;
      const active = passage?.block ?? (source ? findReplyBlock(sessionId, source, first) : undefined);
      setAnchors({ byBlock, first, active, passage });
    };
    update();
    if (!picks.length && !first) return;
    const observer = new MutationObserver(records => {
      if (records.some(record => {
        const target = record.target instanceof Element ? record.target : record.target.parentElement;
        if (target?.closest("[data-pick-ui]")) return false;
        if (record.type === "characterData") return true;
        return [...record.addedNodes, ...record.removedNodes].some(node => !(node instanceof Element && node.hasAttribute("data-pick-ui")));
      })) update();
    });
    for (const view of document.querySelectorAll<HTMLElement>("[data-pick-session]")) {
      if (view.dataset.pickSession === sessionId) observer.observe(view, { childList: true, subtree: true, characterData: true });
    }
    return () => observer.disconnect();
  }, [mode, sessionId, picks, source, first]);
  useEffect(() => {
    if (mode !== "reply") return;
    let marked: HTMLElement | undefined;
    const highlight = (next?: HTMLElement) => {
      if (marked) delete marked.dataset.pickTarget;
      marked = next;
      if (next) next.dataset.pickTarget = "true";
    };
    const hover = (event: PointerEvent) => highlight(replyTarget(event.target, sessionId));
    const select = (block: HTMLElement) => {
      const passage = selectedPassage(sessionId);
      pickPassage(block, passage?.block === block ? passage : undefined);
    };
    const click = (event: MouseEvent) => {
      const block = replyTarget(event.target, sessionId);
      if (!block) return;
      event.preventDefault();
      event.stopPropagation();
      select(block);
    };
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.target instanceof Element && event.target.closest("input,textarea,button,[contenteditable],[role=dialog],[role=menu]")) return;
      if (event.key === "Escape") { event.preventDefault(); if (selection(sessionId).edit) cancelEdit(sessionId); else setPickMode(sessionId); }
      if (event.key === "Enter" && marked?.isConnected && replyTarget(marked, sessionId)) {
        event.preventDefault(); select(marked);
      }
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      const targets = Array.from(document.querySelectorAll<HTMLElement>("[data-pick-message] :is(p,h1,h2,h3,h4,h5,h6,li,pre,td,th)"))
        .filter(node => replyTarget(node, sessionId) === node && node.getClientRects().length);
      if (!targets.length) return;
      event.preventDefault();
      const index = marked ? targets.indexOf(marked) : -1;
      const next = targets[index < 0 ? targets.length - 1 : (index + (event.key === "ArrowUp" ? -1 : 1) + targets.length) % targets.length];
      highlight(next);
      next?.scrollIntoView({ block: "nearest" });
    };
    document.addEventListener("pointerover", hover, true);
    document.addEventListener("click", click, true);
    document.addEventListener("keydown", key);
    return () => {
      highlight();
      document.removeEventListener("pointerover", hover, true);
      document.removeEventListener("click", click, true);
      document.removeEventListener("keydown", key);
    };
  }, [sessionId, mode, pickPassage]);
  if (typeof mode === "symbol") return null;
  if (edit && !source?.startsWith("Assistant reply ")) return <PickReview key={edit.key} sessionId={sessionId} edit={edit} />;
  // Keep the selection listener alive while the field has focus: a right-click
  // can dismiss the editor between pointerdown and contextmenu.
  const capture = !mode && <ReplySelection sessionId={sessionId} onPick={pickPassage} actionSlot={actionSlot}
    active={edit && anchors?.first === first ? anchors?.passage : undefined} />;
  if (!anchors || first !== anchors.first) return <>{capture}</>;
  return <>
    {capture}
    {[...anchors.byBlock].flatMap(([block, attached]) => attached.map(pick => {
      if (edit?.existing === pick) return null;
      const n = picks.indexOf(pick) + 1;
      return <ReplySlot block={block} key={pick.id}>
        <PickBadge pick={pick} number={n} onClick={() => editPick(sessionId, pick)} />
      </ReplySlot>;
    }))}
    {edit && (anchors.active
      ? <ReplyEditor key={edit.key} sessionId={sessionId} edit={edit} block={anchors.active} passage={anchors.passage} />
      : <PickReview key={edit.key} sessionId={sessionId} edit={edit} />)}
  </>;
}
