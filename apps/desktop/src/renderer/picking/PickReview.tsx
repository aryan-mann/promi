import { Check, ChevronDown, ChevronUp, MessageSquare, MousePointer2, Undo2, X } from "lucide-react";
import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { ComposerChip } from "../components/ComposerChip.js";
import { Button } from "../components/ui/button.js";
import { Popover, PopoverContent, PopoverTrigger } from "../components/ui/popover.js";
import { MAX_COMMENT, usePicks, type DraftPick } from "./picks.js";
import { cancelEdit, confirmPick, discardPick, editPick, setPickMode, undoRemove, updateEdit, usePicking, type PickEdit } from "./pick-session.js";
import "./picking.css";

export function PickBadge({ pick, number, onClick, style }: {
  pick: DraftPick; number: number; onClick(): void; style?: CSSProperties;
}) {
  return <Button type="button" unstyled className="pick-badge" aria-label={`Edit pick ${number}`} title={pick.comment || pick.text}
    style={style} onClick={onClick}><MessageSquare aria-hidden="true" />{number}</Button>;
}

/** The same host-owned editor under a reply, over a preview or by the draft for a detached snapshot. */
export function PickReview({ sessionId, edit, placement = "draft" }: { sessionId: string; edit: PickEdit; placement?: "reply" | "preview" | "draft" }) {
  const field = useRef<HTMLTextAreaElement>(null);
  const { warning } = usePicking(sessionId);
  const picks = usePicks(sessionId);
  const { choices, existing, index, source, comment } = edit;
  const selected = choices[index];
  useLayoutEffect(() => {
    const input = field.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    if (placement !== "reply") input.closest("[data-pick-ui]")?.scrollIntoView({ block: "nearest" });
  }, [edit.key, warning, placement]);
  if (!selected) return null;
  const clear = () => existing ? discardPick(sessionId, existing, picks.indexOf(existing)) : cancelEdit(sessionId);
  const save = () => confirmPick(sessionId, edit);
  const name = source.startsWith("Assistant reply ") ? "Assistant reply" : source.split("/").at(-1);
  return <span className="pick-review" data-pick-ui="editor" data-semantic-id="pick-review" role="group" aria-label="Pick note">
    {(placement !== "reply" || index > 0 || selected.location.endsWith(" · selection")) && <span className="pick-excerpt" dir="auto">
      {selected.text || selected.location}
    </span>}
    <span className="pick-line">
      <textarea ref={field} className="pick-comment" rows={1} aria-label="Comment on pick" placeholder="Add a note…"
        value={comment} maxLength={MAX_COMMENT} onChange={event => updateEdit(sessionId, edit, { comment: event.target.value })}
        onKeyDown={event => {
          event.stopPropagation();
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape") { event.preventDefault(); cancelEdit(sessionId); }
          if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); save(); }
        }} />
      {choices.length > 1 && <>
        {index > 0 && <Button type="button" unstyled aria-label="Narrower" title="Narrower" onClick={() => updateEdit(sessionId, edit, { index: index - 1 })}><ChevronDown /></Button>}
        {index + 1 < choices.length && <Button type="button" unstyled aria-label="Wider" title="Wider" onClick={() => updateEdit(sessionId, edit, { index: index + 1 })}><ChevronUp /></Button>}
      </>}
      <Button type="button" unstyled aria-label={existing ? "Remove pick" : "Cancel pick"} onClick={clear}><X /></Button>
      <Button type="button" unstyled className="pick-save" aria-label="Save pick" title="Save pick" onClick={save}><Check /></Button>
    </span>
    {placement === "draft" && <details className="pick-source"><summary>{name} · Source</summary><span dir="ltr">{source} · {selected.location}</span></details>}
    {warning && <span className="pick-warning" role="alert">{warning}</span>}
  </span>;
}

export function PicksChip({ sessionId, disabled }: { sessionId: string; disabled: boolean }) {
  const { mode, removed } = usePicking(sessionId);
  const picks = usePicks(sessionId);
  const [open, setOpen] = useState(false);
  if (!picks.length && !mode && !removed) return null;
  return <div className="pick-chips" data-semantic-id="draft-picks">
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger disabled={disabled} render={<ComposerChip icon={MousePointer2} tone={mode ? "accent" : "neutral"} disclosure>Picks</ComposerChip>} />
      <PopoverContent side="top" align="start" className="pick-menu" aria-label="Picks" finalFocus={false}>
        <Button type="button" unstyled className="pick-switch" role="switch" aria-checked={Boolean(mode)} onClick={() => {
          setOpen(false); setPickMode(sessionId, mode ? undefined : "reply");
        }}>Pick mode<span aria-hidden="true" /></Button>
        {picks.map((pick, i) => <div className="pick-item" key={pick.id}>
          <Button type="button" unstyled aria-label={`Edit pick ${i + 1}: ${pick.comment || pick.text || pick.location}`}
            title={`${pick.source} · ${pick.location}`} onClick={() => { setOpen(false); editPick(sessionId, pick); }}>
            <span className="pick-number">{i + 1}</span><span className="pick-lines"><span dir="auto">{pick.comment || pick.text || pick.location}</span>
              {pick.comment && <small dir="auto">{pick.text || pick.location}</small>}</span>
          </Button>
          <Button type="button" unstyled aria-label={`Remove pick ${i + 1}`} onClick={() => {
            if (picks.length === 1) setOpen(false);
            discardPick(sessionId, pick, i);
          }}><X /></Button>
        </div>)}
      </PopoverContent>
    </Popover>
    {removed && <Button unstyled type="button" className="pick-undo" disabled={disabled} onClick={() => undoRemove(sessionId)}><Undo2 />Undo</Button>}
  </div>;
}
