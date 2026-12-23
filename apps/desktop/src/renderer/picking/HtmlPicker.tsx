import { MousePointer2 } from "lucide-react";
import { createContext, use, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { z } from "zod";
import { Button } from "../components/ui/button.js";
import { PickBadge, PickReview } from "./PickReview.js";
import { cancelEdit, canLeavePick, detachPreview, openPick, selection, setPickMode, usePicking } from "./pick-session.js";
import { excerptSchema, matchingPick, usePicks, type Excerpt } from "./picks.js";

// Accept only the structural path produced by the preview helper, never arbitrary metadata.
const elementPath = /^[a-z][a-z0-9-]*:nth-of-type\([1-9]\d*\)(?: > [a-z][a-z0-9-]*:nth-of-type\([1-9]\d*\)){0,7}$/i;
const coordinate = z.number().min(-1_000_000).max(1_000_000);
const target = excerptSchema.extend({
  location: excerptSchema.shape.location.regex(elementPath),
  bounds: z.object({ top: coordinate, bottom: coordinate, left: coordinate, right: coordinate }),
});
const targets = z.array(target).min(1).max(6);
type Target = z.infer<typeof target> & { above: boolean };

// The viewer provides a slot beside its own actions, including in Peek and full screen.
export const HtmlPickToolbar = createContext<HTMLSpanElement | null>(null);

/** The shield receives the click instead of the page, so picking a link or button cannot run it. */
export function HtmlPicker({ frame, sessionId, source }: {
  frame: RefObject<HTMLIFrameElement | null>; sessionId: string; source: string;
}) {
  const [owner] = useState(() => Symbol("preview"));
  const active = usePicking(sessionId, state => state.mode === owner);
  const toolbar = use(HtmlPickToolbar);
  useLayoutEffect(() => {
    return () => {
      // If the preview goes away, a typed note remains editable by the composer.
      if (selection(sessionId).mode === owner) detachPreview(sessionId);
    };
  }, [sessionId, owner]);
  return <>
    {toolbar && createPortal(
      <Button type="button" variant="ghost" size="icon-sm" className="html-pick-button" aria-pressed={active}
        aria-label="Pick" title={active ? "Stop picking" : "Pick an element"} data-semantic-id="html-pick"
        onClick={() => setPickMode(sessionId, active ? undefined : owner)}>
        <MousePointer2 aria-hidden="true" />
      </Button>, toolbar)}
    {active && <HtmlSelection frame={frame} sessionId={sessionId} source={source} owner={owner} />}
  </>;
}

function HtmlSelection({ frame, sessionId, source, owner }: {
  frame: RefObject<HTMLIFrameElement | null>; sessionId: string; source: string; owner: symbol;
}) {
  const [error, setError] = useState("");
  const [anchors, setAnchors] = useState<Target[]>([]);
  const picks = usePicks(sessionId);
  const { edit } = usePicking(sessionId);
  const pending = useRef<MessagePort | undefined>(undefined);
  const shield = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const child = element.contentWindow;
    const wasInert = element.inert;
    element.inert = true;
    let { clientWidth, clientHeight } = element;
    const visibility = new ResizeObserver(() => {
      // Old hit boxes no longer describe a reflowed page. Keep the editor and its quote.
      if (clientWidth !== element.clientWidth || clientHeight !== element.clientHeight) {
        setAnchors([]);
        ({ clientWidth, clientHeight } = element);
      }
      if (!element.getClientRects().length && selection(sessionId).mode === owner) detachPreview(sessionId);
    });
    visibility.observe(element);
    shield.current?.focus({ preventScroll: true });
    const cancel = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      pending.current?.close();
      pending.current = undefined;
      if (selection(sessionId).edit) cancelEdit(sessionId); else setPickMode(sessionId);
    };
    window.addEventListener("keydown", cancel, true);
    return () => {
      visibility.disconnect();
      element.inert = wasInert;
      window.removeEventListener("keydown", cancel, true);
      child?.postMessage({ type: "promi:pick-point" }, "*");
      pending.current?.close();
      pending.current = undefined;
    };
  }, [frame, sessionId, owner]);

  const point = (event: MouseEvent<HTMLButtonElement>, choose: boolean) => {
    const iframe = frame.current;
    if (!iframe?.contentWindow || (choose && !canLeavePick(sessionId))) return;
    const rect = iframe.getBoundingClientRect();
    const { clientHeight: viewportHeight, clientWidth: viewportWidth } = iframe;
    const keyboard = choose && !event.detail;
    const x = keyboard ? iframe.clientWidth / 2 : (event.clientX - rect.left) * iframe.clientWidth / rect.width;
    const y = keyboard ? iframe.clientHeight / 2 : (event.clientY - rect.top) * iframe.clientHeight / rect.height;
    const request = { type: "promi:pick-point", x, y };
    if (!choose) { iframe.contentWindow.postMessage(request, "*"); return; }
    pending.current?.close();
    const prior = selection(sessionId).edit;
    const { port1, port2 } = new MessageChannel();
    pending.current = port1;
    const finish = (data: unknown) => {
      if (pending.current !== port1) return;
      pending.current = undefined;
      port1.close();
      const current = selection(sessionId);
      if (current.mode !== owner || current.edit !== prior || iframe.clientHeight !== viewportHeight || iframe.clientWidth !== viewportWidth) return;
      const result = targets.safeParse(Array.isArray(data) && data.length <= 6 ? data : null);
      if (!result.success) { setError("Pick another element"); return; }
      setError("");
      // Geometry belongs to this frame only. Never store it with a draft or send annotations into the page.
      const hits = result.data.map(hit => ({ ...hit, above: hit.bounds.bottom + 100 > viewportHeight && hit.bounds.top > 100 }));
      const choices = result.data.map(({ location, text }) => ({ location, text }));
      const retained = anchors.filter(item => !choices.some(choice => sameTarget(choice, item)) && matchingPick(sessionId, source, item));
      setAnchors([...hits, ...retained]);
      openPick(sessionId, source, choices, matchingPick(sessionId, source, choices[0]));
    };
    port1.onmessage = event => finish(event.data);
    window.setTimeout(() => finish(null), 2000);
    iframe.contentWindow.postMessage(request, "*", [port2]);
  };
  const selected = edit?.choices[edit.index];
  const anchor = selected && anchors.find(item => sameTarget(selected, item));
  const box = anchor?.bounds;
  const y = !box ? "100cqh" : anchor.above ? `${box.top - 4}px - 100%` : `${box.bottom + 4}px`;
  return <div className="html-pick-layer" data-pick-ui="preview">
    <Button type="button" unstyled ref={shield} className="html-pick-shield" aria-label="Pick an element in the page"
      onPointerLeave={() => frame.current?.contentWindow?.postMessage({ type: "promi:pick-point" }, "*")}
      onPointerMove={event => point(event, false)} onClick={event => point(event, true)} />
    {picks.map((pick, i) => {
      if (pick.source !== source || pick === edit?.existing) return null;
      const bounds = anchors.find(item => sameTarget(pick, item))?.bounds;
      if (!bounds) return null;
      return <PickBadge key={pick.id} pick={pick} number={i + 1} onClick={() => openPick(sessionId, source, [pick], pick)}
        style={{ left: `clamp(0px, ${bounds.right - 16}px, 100% - 42px)`, top: `clamp(0px, ${bounds.bottom - 10}px, 100% - 24px)` }} />;
    })}
    {box && <div className="html-pick-highlight" style={{ left: box.left, top: box.top,
      width: box.right - box.left, height: box.bottom - box.top }} />}
    {edit && <div className="html-pick-note" style={{
      transform: `translate(clamp(4px, ${box?.left ?? 4}px, 100cqw - 100% - 4px),
        clamp(4px, ${y}, 100cqh - 100% - 4px))`,
    }}>
      <PickReview key={edit.key} sessionId={sessionId} edit={edit} placement="preview" />
    </div>}
    {error && <span className="html-pick-error" role="status">{error}</span>}
  </div>;
}

function sameTarget(a: Excerpt, b: Excerpt) {
  return a.location === b.location && a.text === b.text;
}
