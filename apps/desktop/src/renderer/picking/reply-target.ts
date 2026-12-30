import { MAX_EXCERPT, type Excerpt } from "./picks.js";

const blocks = "p,h1,h2,h3,h4,h5,h6,li,ul,ol,pre,blockquote,td,th,tr,table,section,article,div,figure";
const excluded = "[data-pick-ui],form,input,textarea,select,[contenteditable],.message-ui,.ui-tool-activity,[hidden],[aria-hidden=true]";

export function replyTarget(target: EventTarget | null, sessionId: string) {
  if (!(target instanceof Element) || target.closest(excluded)) return;
  const reply = target.closest<HTMLElement>("[data-pick-message]");
  if (!reply || reply.closest<HTMLElement>("[data-pick-session]")?.dataset.pickSession !== sessionId) return;
  const block = target.closest<HTMLElement>(blocks);
  if (!block || !reply.contains(block) || block === reply || block.querySelector("input,textarea:not(.pick-comment),select,[contenteditable],.message-ui,.ui-tool-activity")) return;
  return block;
}

// Never quote a badge, source reference or someone’s unfinished comment as reply text.
export function blockText(block: HTMLElement) {
  const controls = Array.from(block.querySelectorAll<HTMLElement>("[data-pick-slot]"));
  for (const control of controls) control.hidden = true;
  try { return (block.innerText ?? block.textContent ?? "").trim(); }
  finally { for (const control of controls) control.hidden = false; }
}

export interface Passage {
  block: HTMLElement;
  range: Range;
  text: string;
}

// Keep the live range local to this view. Focusing the comment field can clear the native selection.
export function selectedPassage(sessionId: string): Passage | undefined {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
  const range = selection.getRangeAt(0);
  const common = range.commonAncestorContainer;
  const block = replyTarget(common instanceof Element ? common : common.parentElement, sessionId);
  if (!block || Array.from(block.querySelectorAll(`${excluded},button`)).some(node => range.intersectsNode(node))) return;
  const text = selection.toString();
  if (text.trim()) return { block, range: range.cloneRange(), text };
}

function bounded(text: string) {
  return text.length > MAX_EXCERPT ? text.slice(0, MAX_EXCERPT - 1) + "…" : text;
}

export function describeReply(block: HTMLElement, sessionId: string, passage?: string) {
  const reply = block.closest<HTMLElement>("[data-pick-message]");
  if (!reply) return;
  const choices: Excerpt[] = [];
  for (let node: HTMLElement | null = block; node && node !== reply; node = node.parentElement) {
    if (replyTarget(node, sessionId) !== node) continue;
    const text = blockText(node);
    const location = `${node.localName} ${Array.from(reply.querySelectorAll(node.localName)).indexOf(node) + 1}`;
    if (node === block && passage && passage !== text) choices.push({ location: `${location} · selection`, text: bounded(passage) });
    if (text && choices.at(-1)?.text !== bounded(text)) choices.push({ location, text: bounded(text) });
  }
  return { source: `Assistant reply ${reply.dataset.pickMessage}`, choices };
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
    if (match[3] ? text.includes(snapshot.trim()) : bounded(text) === snapshot) return block;
  }
}
