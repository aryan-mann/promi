import { editQueuedMessage } from "@promi/client";
import { MAX_SESSION_MESSAGE_CHARS, type PendingWorkItem } from "@promi/protocol";
import { useMutation } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useCoreConnection } from "../app-state-query.js";
import {
  queuedEditParts, queuedEditText, queuedMessageEditConflict, type PendingMessage, type QueuedEditPart,
} from "../queued-message-edit.js";
import { Button } from "./ui/button.js";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog.js";
import { Textarea } from "./ui/textarea.js";

export function QueuedMessageEditor({ sessionId, initial, current, onClose }: {
  sessionId: string;
  initial: PendingMessage;
  current: PendingWorkItem | undefined;
  onClose: () => void;
}) {
  const connection = useCoreConnection();
  const [parts, setParts] = useState(() => queuedEditParts(initial.text));
  const text = queuedEditText(parts);
  const firstField = parts.findIndex(part => part.kind === "text" || part.kind === "note");
  const save = useMutation({
    mutationFn: async () => {
      if (!connection) throw new Error("Promi is not connected");
      await editQueuedMessage(connection, sessionId, initial.id, { text, expectedText: initial.text });
    },
    onSuccess: onClose,
  });
  const conflict = queuedMessageEditConflict(initial, current);
  const excess = text.length - MAX_SESSION_MESSAGE_CHARS;
  const error = save.isPending ? undefined : conflict ?? (excess > 0
    ? `Shorten the message by ${excess} ${excess === 1 ? "character" : "characters"} to keep all context.`
    : save.error?.message);
  const disabled = !connection || save.isPending || Boolean(conflict) || excess > 0 ||
    text === initial.text || !text.trim();

  return <Dialog open onOpenChange={(open) => { if (!open && !save.isPending) onClose(); }}>
    <DialogContent data-semantic-id="queued-message-editor">
      <form className="flex min-w-0 flex-col gap-4" onSubmit={(event) => {
        event.preventDefault();
        if (!disabled) save.mutate();
      }}>
        <DialogTitle>Edit queued message</DialogTitle>
        <DialogDescription>
          Save changes before this message starts sending. Its place in the queue and attachments stay the same.
          {initial.imageCount > 0 ? ` ${initial.imageCount} attached ${initial.imageCount === 1 ? "image" : "images"} will be kept.` : ""}
        </DialogDescription>
        {parts.map((part, index) => <DraftPart key={index} part={part} autoFocus={index === firstField}
          disabled={save.isPending} onChange={value => {
            setParts(current => current.map((item, i) => i === index ? { ...item, value } : item));
            save.reset();
          }} />)}
        {error ? <p role="alert" className="settings-result error">{error}</p> : null}
        <div className="dialog-actions">
          <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={disabled}>{save.isPending ? "Saving…" : "Save"}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}

function DraftPart({ part, autoFocus, disabled, onChange }: {
  part: QueuedEditPart;
  autoFocus: boolean;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const inputId = useId();
  const [showOriginal, setShowOriginal] = useState(false);
  if (part.kind === "separator") return null;
  if (part.kind === "context") return <details className="min-w-0 text-muted-foreground"
    onToggle={event => setShowOriginal(event.currentTarget.open)}>
    <summary className="cursor-pointer wrap-anywhere">{part.label} · View original</summary>
    {showOriginal ? <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap wrap-anywhere text-xs">{part.value}</pre> : null}
  </details>;
  if (part.kind === "template" && !showOriginal) return <div className="grid min-w-0 gap-2">
    <p className="whitespace-pre-wrap wrap-anywhere">{part.label}</p>
    <p className="text-muted-foreground">This template has already been expanded. To change it, edit the full original, including any repeated note.</p>
    <Button type="button" variant="outline" disabled={disabled} onClick={() => setShowOriginal(true)}>Edit original template</Button>
  </div>;
  return <div className="grid min-w-0 gap-2">
    <label htmlFor={inputId}>{showOriginal ? "Original template and instructions" : "Message"}</label>
    <Textarea id={inputId} autoFocus={autoFocus || showOriginal} rows={5} maxLength={MAX_SESSION_MESSAGE_CHARS}
      className="max-h-[40dvh]" value={part.value} disabled={disabled} onChange={event => onChange(event.target.value)} />
  </div>;
}
