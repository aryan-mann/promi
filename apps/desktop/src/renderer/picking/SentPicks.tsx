import type { SentPick } from "@promi/protocol";
import { AppWindow, ArrowUpRight, ChevronDown, MousePointer2, Reply, X } from "lucide-react";
import { useRef, useState } from "react";

import { useOptionalCanvas } from "../canvas/actions.js";
import { documentPreviewKind } from "../canvas/document-preview.js";
import { Button } from "../components/ui/button.js";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "../components/ui/popover.js";
import { findReplyBlock } from "./ReplyPicker.js";
import "./sent-picks.css";

// This only identifies a page reference. The canvas still resolves it under this chat's policy.
function isPage(source: string) {
  if (source.split("/").includes("..")) return false;
  const kind = documentPreviewKind(source);
  return (/^\/(?!\/)[^\0\r\n]+$/u.test(source) && (kind === "html" || kind === "design")) ||
    /^promi:\/\/[a-z0-9][a-z0-9._/-]{0,255}\.html$/u.test(source);
}

function focusPassage(block: HTMLElement) {
  const temporary = !block.hasAttribute("tabindex");
  if (temporary) block.tabIndex = -1;
  block.dataset.sentPickHighlight = "";
  block.addEventListener("blur", () => {
    delete block.dataset.sentPickHighlight;
    if (temporary) block.removeAttribute("tabindex");
  }, { once: true });
  block.focus({ preventScroll: true });
  block.scrollIntoView({ block: "center", inline: "nearest" });
}

export function SentPicks({ picks }: { picks: readonly SentPick[] }) {
  const canvas = useOptionalCanvas();
  const trigger = useRef<HTMLButtonElement>(null);
  const first = useRef<HTMLButtonElement>(null);
  const jumped = useRef(false);
  const [open, setOpen] = useState(false);
  const [missing, setMissing] = useState<number>();
  if (!picks.length) return null;

  const visit = (pick: SentPick, index: number) => {
    // The popup lives in a portal. Resolve only inside the trigger's own transcript, on demand.
    const view = trigger.current?.closest<HTMLElement>("[data-pick-session]");
    const sessionId = view?.dataset.pickSession;
    if (pick.source.startsWith("Assistant reply ")) {
      const block = view && sessionId && findReplyBlock(sessionId, pick.source, pick, view);
      if (!block) { setMissing(index); return; }
      jumped.current = true;
      focusPassage(block);
    } else if (canvas && (!sessionId || canvas.sessionId === sessionId) && isPage(pick.source)) {
      canvas.openPath(pick.source);
    } else {
      setMissing(index);
      return;
    }
    setOpen(false);
  };

  const label = picks.length === 1 ? "pick" : "picks";
  return <Popover open={open} onOpenChange={next => {
    if (next) { jumped.current = false; setMissing(undefined); }
    setOpen(next);
  }}>
    <PopoverTrigger ref={trigger} type="button" className="sent-context-chip" data-pick-ui="sent" data-semantic-id="sent-picks">
      <span><MousePointer2 aria-hidden="true" />{`${picks.length} ${label}`}<ChevronDown aria-hidden="true" /></span>
    </PopoverTrigger>
    <PopoverContent align="end" side="top" className="sent-picks-panel motion-reduce:animate-none" data-pick-ui="sent"
      initialFocus={first} finalFocus={() => !jumped.current}>
      <div className="sent-picks-head">
        <PopoverTitle>{picks.length} saved {label}</PopoverTitle>
        <Button type="button" unstyled aria-label="Close picks" onClick={() => setOpen(false)}><X aria-hidden="true" /></Button>
      </div>
      {picks.map((pick, index) => {
        const reply = pick.source.startsWith("Assistant reply ");
        const SourceIcon = reply ? Reply : AppWindow;
        const name = reply ? "Assistant reply" : pick.source.split("/").at(-1) || pick.source;
        return <div key={index} className="sent-pick-entry">
          <Button ref={index === 0 ? first : undefined} type="button" unstyled className="sent-pick-row"
            title={`${pick.source} · ${pick.location}`} onClick={() => visit(pick, index)}>
            <span className="sent-pick-number">{index + 1}</span>
            <span className="sent-pick-detail">
              {pick.comment && <span dir="auto" className="sent-pick-note">{pick.comment}</span>}
              <span dir="auto" className="sent-pick-quote">{pick.text || pick.location}</span>
              <span className="sent-pick-source">
                <SourceIcon aria-hidden="true" /><span className="sr-only">{reply ? "Go to" : "Open in canvas:"}</span>
                <span dir="auto">{name}</span><ArrowUpRight aria-hidden="true" />
              </span>
            </span>
          </Button>
          <div role="status">{missing === index && (reply ? "This passage isn’t available here." : "Source unavailable.")}</div>
        </div>;
      })}
    </PopoverContent>
  </Popover>;
}
