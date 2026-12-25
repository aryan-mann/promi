import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { PickBadge, PickReview } from "./PickReview.js";
import { cancelEdit, editPick, openPick, selection, setPickMode, usePicking } from "./pick-session.js";
import { MAX_EXCERPT, matchingPick, usePicks, type DraftPick, type Excerpt } from "./picks.js";

const blocks = "p,h1,h2,h3,h4,h5,h6,li,ul,ol,pre,blockquote,td,th,tr,table,section,article,div,figure";
const excluded = "[data-pick-ui],form,input,textarea,select,[contenteditable],.message-ui,.ui-tool-activity,[hidden],[aria-hidden=true]";

function replyTarget(target: EventTarget | null, sessionId: string) {
  if (!(target instanceof Element) || target.closest(excluded)) return;
  const reply = target.closest<HTMLElement>("[data-pick-message]");
  if (!reply || reply.closest<HTMLElement>("[data-pick-session]")?.dataset.pickSession !== sessionId) return;
  const block = target.closest<HTMLElement>(blocks);
  if (!block || !reply.contains(block) || block === reply || block.querySelector("input,textarea:not(.pick-comment),select,[contenteditable],.message-ui,.ui-tool-activity")) return;
  return block;
}

// Never quote a badge, source reference or someone’s unfinished comment as reply text.
function blockText(block: HTMLElement) {
  const controls = Array.from(block.querySelectorAll<HTMLElement>("[data-pick-slot]"));
  for (const control of controls) control.hidden = true;
  try { return (block.innerText ?? block.textContent ?? "").trim(); }
  finally { for (const control of controls) control.hidden = false; }
}

function describe(block: HTMLElement, sessionId: string) {
  const reply = block.closest<HTMLElement>("[data-pick-message]")!;
  const choices: Excerpt[] = [];
  const selection = window.getSelection();
  const range = selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : undefined;
  const passage = range && block.contains(range.commonAncestorContainer) &&
    !Array.from(block.querySelectorAll("[data-pick-slot]")).some(node => range.intersectsNode(node)) ? selection?.toString().trim() : undefined;
  for (let node: HTMLElement | null = block; node && node !== reply; node = node.parentElement) {
    if (replyTarget(node, sessionId) !== node) continue;
    const text = blockText(node);
    const location = `${node.localName} ${Array.from(reply.querySelectorAll(node.localName)).indexOf(node) + 1}`;
    if (node === block && passage && passage !== text) choices.push({ location: `${location} · selection`, text: passage });
    if (text && choices.at(-1)?.text !== text) choices.push({ location, text });
  }
  return { source: `Assistant reply ${reply.dataset.pickMessage}`, choices: choices.map(({ location, text }) => ({
    location, text: text.length > MAX_EXCERPT ? text.slice(0, MAX_EXCERPT - 1) + "…" : text,
  })) };
}

// Locate by session, message and the original block, never by an arbitrary selector from storage.
export function findReplyBlock(sessionId: string, source: string, excerpt?: Excerpt, view: ParentNode = document) {
  if (!excerpt?.text.trim()) return;
  const match = /^(\w+) ([1-9]\d*)( · selection)?$/.exec(excerpt.location);
  if (!match) return;
  const tag = blocks.split(",").find(name => name === match[1]);
  if (!tag) return;
  for (const reply of view.querySelectorAll<HTMLElement>("[data-pick-message]")) {
    if (`Assistant reply ${reply.dataset.pickMessage}` !== source) continue;
    const block = reply.querySelectorAll<HTMLElement>(tag)[Number(match[2]) - 1];
    if (!block || replyTarget(block, sessionId) !== block || !block.getClientRects().length) continue;
    const text = blockText(block);
    const snapshot = excerpt.text;
    const bounded = text.length > MAX_EXCERPT ? text.slice(0, MAX_EXCERPT - 1) + "…" : text;
    if (match[3] ? text.includes(snapshot) : bounded === snapshot) return block;
  }
}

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

export function ReplyPicker({ sessionId }: { sessionId: string }) {
  const { mode, edit } = usePicking(sessionId);
  const picks = usePicks(sessionId);
  const source = edit?.source;
  const first = edit?.choices[0];
  const [anchors, setAnchors] = useState<{ byBlock: Map<HTMLElement, DraftPick[]>; active?: HTMLElement; first?: Excerpt }>();
  // Resolve against committed Markdown only. In particular, never hide slots to measure
  // innerText during React render or on each edit keystroke.
  useLayoutEffect(() => {
    if (mode !== "reply") { setAnchors(undefined); return; }
    const update = () => {
      const byBlock = new Map<HTMLElement, DraftPick[]>();
      for (const pick of picks) {
        const block = findReplyBlock(sessionId, pick.source, pick);
        if (block) byBlock.set(block, [...(byBlock.get(block) ?? []), pick]);
      }
      setAnchors({ byBlock, first, active: source ? findReplyBlock(sessionId, source, first) : undefined });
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
      const result = describe(block, sessionId);
      openPick(sessionId, result.source, result.choices, matchingPick(sessionId, result.source, result.choices[0]));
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
  }, [sessionId, mode]);
  if (typeof mode === "symbol") return null;
  if (!anchors || mode !== "reply") return mode !== "reply" && edit ? <PickReview key={edit.key} sessionId={sessionId} edit={edit} /> : null;
  const editor = edit && first === anchors.first && <PickReview key={edit.key} sessionId={sessionId} edit={edit} placement={anchors.active ? "reply" : "draft"} />;
  return <>
    {[...anchors.byBlock].flatMap(([block, attached]) => attached.map(pick => {
      if (edit?.existing === pick) return null;
      const n = picks.indexOf(pick) + 1;
      return <ReplySlot block={block} key={pick.id}>
        <PickBadge pick={pick} number={n} onClick={() => editPick(sessionId, pick)} />
      </ReplySlot>;
    }))}
    {editor && anchors.active ? <ReplySlot key={edit?.key} block={anchors.active}>{editor}</ReplySlot> : editor}
  </>;
}
