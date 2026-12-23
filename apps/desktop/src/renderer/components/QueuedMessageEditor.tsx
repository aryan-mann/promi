import { editQueuedMessage } from "@promi/client";
import { MAX_SESSION_MESSAGE_CHARS, type PendingWorkItem } from "@promi/protocol";
import { useMutation } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useCoreConnection } from "../app-state-query.js";
import { queuedMessageEditConflict, type PendingMessage } from "../queued-message-edit.js";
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
  const inputId = useId();
  const [text, setText] = useState(initial.text);
  const save = useMutation({
    mutationFn: async () => {
      if (!connection) throw new Error("Promi is not connected");
      await editQueuedMessage(connection, sessionId, initial.id, { text, expectedText: initial.text });
    },
    onSuccess: onClose,
  });
  const conflict = queuedMessageEditConflict(initial, current);
  const error = save.isPending ? undefined : conflict ?? save.error?.message;
  const disabled = !connection || save.isPending || Boolean(conflict) ||
    text === initial.text || (!text.trim() && initial.imageCount === 0);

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
        <label htmlFor={inputId}>Message</label>
        <Textarea id={inputId} autoFocus rows={5} maxLength={MAX_SESSION_MESSAGE_CHARS}
          value={text} disabled={save.isPending} onChange={(event) => { setText(event.target.value); save.reset(); }} />
        {error ? <p role="alert" className="settings-result error">{error}</p> : null}
        <div className="dialog-actions">
          <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={disabled}>{save.isPending ? "Saving…" : "Save"}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}
