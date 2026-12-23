import { MAX_HTML_PREVIEW_BYTES } from "@promi/protocol";
import { MAX_EXCERPT } from "./picks.js";

// Static code for display-only previews. No host data, credentials, document URLs, or
// chat identifiers enter this frame. Only a host click supplies a one-use reply port.
const bridge = String.raw`<script>(() => {
  let outline;
  const blocked = 'input,textarea,select,option,[contenteditable],iframe,object,embed,[hidden],[aria-hidden="true"]';
  function locate(node) {
    const path = [];
    for (let el = node; el && el !== document.body && path.length < 8; el = el.parentElement) {
      let index = 1;
      for (let prev = el.previousElementSibling; prev; prev = prev.previousElementSibling) {
        if (prev.localName === el.localName) index++;
      }
      path.unshift(el.localName + ':nth-of-type(' + index + ')');
    }
    while (path.length > 1 && path.join(' > ').length > 512) path.shift();
    return path.join(' > ');
  }
  addEventListener('message', event => {
    if (event.source !== parent || event.data?.type !== 'promi:pick-point') return;
    const { x, y } = event.data;
    const port = event.ports[0];
    outline?.remove();
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const hit = document.elementFromPoint(x, y);
    const node = hit?.closest('svg') || hit;
    if (!node || node === document.documentElement || node === document.body || node.closest(blocked)) {
      port?.postMessage([]); return;
    }
    if (!port) {
      const box = node.getBoundingClientRect();
      outline = document.createElement('div');
      outline.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483647;background:color-mix(in srgb,Highlight 9%,transparent);left:'+box.left+'px;top:'+box.top+'px;width:'+box.width+'px;height:'+box.height+'px';
      document.body.append(outline);
      return;
    }
    const choices = [];
    for (let el = node; el && el !== document.body && choices.length < 6; el = el.parentElement) {
      const text = el.querySelector(blocked) ? '' : (el.innerText || '').trim();
      const { top, right, bottom, left } = el.getBoundingClientRect();
      choices.push({ location: locate(el), bounds: { top, right, bottom, left }, text: text.length > ${MAX_EXCERPT} ? text.slice(0, ${MAX_EXCERPT - 1}) + '…' : text });
    }
    port.postMessage(choices);
    port.close();
  });
})();</script>`;

/** Preserve the page's doctype and never penalize an otherwise valid near-limit preview. */
export function withPickBridge(html: string): string {
  if ((html.length + bridge.length) * 3 > MAX_HTML_PREVIEW_BYTES &&
    new TextEncoder().encode(html).length + new TextEncoder().encode(bridge).length > MAX_HTML_PREVIEW_BYTES) return html;
  const start = /^\s*<!doctype[^>]*>/i.exec(html)?.[0].length ?? 0;
  return html.slice(0, start) + bridge + html.slice(start);
}
