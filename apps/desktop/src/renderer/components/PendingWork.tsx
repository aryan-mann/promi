import {
  removeQueuedMessage,
  reorderPendingWork,
  sendQueuedMessages,
} from "@promi/client";
import type { PendingWorkItem } from "@promi/protocol";
import { useMutation } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Command, MessageCircle, MoreHorizontal, Pencil, X } from "lucide-react";
import { useState, type KeyboardEvent } from "react";

import { useCoreConnection } from "../app-state-query.js";
import { Button } from "./ui/button.js";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog.js";
import { canEditPendingMessage, type PendingMessage } from "../queued-message-edit.js";
import { parseQuickMessage } from "../quick-message.js";
import { QueuedMessageEditor } from "./QueuedMessageEditor.js";

const EMPTY: readonly PendingWorkItem[] = [];

function pendingWorkPreview(item: PendingWorkItem): string {
  const quickMessage = item.kind === "message" && item.imageCount === 0 ? parseQuickMessage(item.text) : undefined;
  if (!quickMessage) return item.text || "Image message";
  return quickMessage.note ? `${quickMessage.label}: ${quickMessage.note}` : quickMessage.label;
}

export function PendingWork({ sessionId, items = EMPTY, interrupting }: {
  sessionId: string;
  items?: readonly PendingWorkItem[];
  interrupting: boolean;
}) {
  const connection = useCoreConnection();
  const [draggedId, setDraggedId] = useState<string>();
  const [editing, setEditing] = useState<PendingMessage>();
  const [options, setOptions] = useState<PendingWorkItem>();
  const [optimisticOrder, setOptimisticOrder] = useState<{
    sourceIds: readonly string[];
    targetIds: readonly string[];
  }>();
  const serverIds = items.map((item) => item.id);
  const orderedItems = optimisticOrder && sameOrder(serverIds, optimisticOrder.sourceIds)
    ? orderPendingWorkItems(items, optimisticOrder.targetIds)
    : items;
  const send = useMutation({
    mutationFn: (id: string) => {
      if (!connection) throw new Error("Promi is not connected");
      return sendQueuedMessages(connection, sessionId, [id]);
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => {
      if (!connection) throw new Error("Promi is not connected");
      return removeQueuedMessage(connection, sessionId, id);
    },
  });
  const reorder = useMutation({
    mutationFn: (ids: readonly string[]) => {
      if (!connection) throw new Error("Promi is not connected");
      return reorderPendingWork(connection, sessionId, ids);
    },
    onError: () => setOptimisticOrder(undefined),
  });
  const actionError = send.error ?? remove.error ?? reorder.error;
  if (items.length === 0 && !actionError && !editing && !options) return null;

  const selected = items.find((item) => item.id === options?.id);
  const selectedIndex = orderedItems.findIndex((item) => item.id === selected?.id);
  const selectedRunning = selected?.status === "sending" || selected?.status === "running";

  const active = orderedItems.some((item) => item.status === "sending" || item.status === "running");
  const reorderDisabled = !connection || active || reorder.isPending;
  const move = (id: string, targetId: string, after: boolean): void => {
    const ids = reorderPendingWorkIds(orderedItems, id, targetId, after);
    if (!ids) return;
    setOptimisticOrder({ sourceIds: serverIds, targetIds: ids });
    reorder.mutate(ids);
  };
  const moveBy = (id: string, offset: -1 | 1): void => {
    const index = orderedItems.findIndex((item) => item.id === id);
    const target = orderedItems[index + offset];
    if (!target) return;
    move(id, target.id, offset > 0);
  };

  return (
    <section className="queued-messages" data-semantic-id="pending-work" aria-label="Pending work">
      <div className="queued-message-list">
        {orderedItems.map((item) => {
          const running = item.status === "sending" || item.status === "running";
          const preview = pendingWorkPreview(item);
          const titleClass = item.kind === "command" ? "queued-command-title" : "queued-message-title";
          const copyClass = item.kind === "command"
            ? "queued-message-copy queued-command-copy"
            : "queued-message-copy queued-message-icon-copy";
          const Icon = item.kind === "command" ? Command : MessageCircle;
          return (
            <div
              className={draggedId === item.id ? "queued-message dragging" : "queued-message"}
              key={item.id}
              data-semantic-id={item.kind === "command" ? "command-activity" : "queued-message"}
              onDragOver={(event) => {
                if (!reorderDisabled && draggedId && draggedId !== item.id) event.preventDefault();
              }}
              onDrop={(event) => {
                event.preventDefault();
                const id = draggedId ?? event.dataTransfer.getData("text/plain");
                if (!id || id === item.id || reorderDisabled) return;
                const bounds = event.currentTarget.getBoundingClientRect();
                move(id, item.id, event.clientY > bounds.top + bounds.height / 2);
                setDraggedId(undefined);
              }}
            >
              <div className={copyClass}>
                <div className={titleClass}>
                  <Button unstyled
                    type="button"
                    className="queued-reorder-handle"
                    draggable={!reorderDisabled && !running}
                    disabled={reorderDisabled || running}
                    aria-label={`Reorder ${item.kind}: ${preview}`}
                    title="Drag to reorder; use arrow keys to move"
                    onDragStart={(event) => {
                      setDraggedId(item.id);
                      event.dataTransfer.effectAllowed = "move";
                      event.dataTransfer.setData("text/plain", item.id);
                    }}
                    onDragEnd={() => setDraggedId(undefined)}
                    onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => {
                      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
                      event.preventDefault();
                      moveBy(item.id, event.key === "ArrowUp" ? -1 : 1);
                    }}
                  >
                    <Icon aria-hidden="true" />
                  </Button>
                  <p title={preview}>{preview}</p>
                  {item.imageCount > 0 ? <span className="queued-mobile-meta" aria-label={`${item.imageCount} attached images`}>+{item.imageCount}</span> : null}
                  {item.status === "failed" ? <span className="queued-mobile-meta">Needs attention</span> : null}
                  {running ? <span className="queued-mobile-meta">{item.kind === "command" ? "Running…" : "Sending…"}</span> : null}
                </div>
                {item.imageCount > 0 ? (
                  <small data-queue-inline>{item.imageCount} attached {item.imageCount === 1 ? "image" : "images"}</small>
                ) : null}
                {item.status === "sending" ? <small data-queue-inline>Sending…</small> : null}
                {item.status === "running" ? <small data-queue-inline>Running…</small> : null}
                {item.status === "failed" && item.kind === "command" ? <small data-queue-inline>Needs attention</small> : null}
                {item.error ? <small role="alert">{item.error}</small> : null}
                {item.status === "failed" && item.kind === "command" ? (
                  <small>Check what happened before removing this command and entering it again.</small>
                ) : null}
              </div>
              <Button size="icon" variant="ghost" className="queued-options-button"
                aria-label={item.kind === "command" ? "Pending command options" : "Queued message options"}
                title="More options" onClick={() => setOptions(item)}>
                <MoreHorizontal size={20} />
              </Button>
              {canEditPendingMessage(item) ? (
                <Button size="icon" variant="ghost" className="queued-desktop-action" disabled={!connection}
                  aria-label="Edit queued message" title="Edit queued message"
                  onClick={() => setEditing(item)}>
                  <Pencil size={15} />
                </Button>
              ) : null}
              {canSendPendingMessageNow(item, interrupting, active) ? (
                <Button
                  size="icon"
                  variant="ghost"
                  disabled={!connection || send.isPending}
                  aria-label="Send message now"
                  title="Stop the current response and send this message now"
                  onClick={() => send.mutate(item.id)}
                >
                  <ArrowUp size={18} />
                </Button>
              ) : null}
              {!running ? (
                <Button
                  size="icon"
                  variant="ghost"
                  className="queued-desktop-action"
                  disabled={!connection || remove.isPending}
                  aria-label={item.kind === "command" ? "Remove pending command" : "Remove pending message"}
                  title={item.kind === "command" ? "Remove pending command" : "Remove pending message"}
                  onClick={() => remove.mutate(item.id)}
                >
                  <X size={14} />
                </Button>
              ) : null}
            </div>
          );
        })}
      </div>
      {actionError ? <p className="settings-result error" role="alert">{actionError.message}</p> : null}
      {options ? <Dialog open onOpenChange={(open) => { if (!open) setOptions(undefined); }}>
        <DialogContent className="queued-options-dialog" showCloseButton={false} data-semantic-id="pending-work-options">
          <DialogTitle>{options.kind === "command" ? "Pending command" : "Queued message"}</DialogTitle>
          <DialogDescription className="queued-options-preview">{pendingWorkPreview(selected ?? options)}</DialogDescription>
          {(selected ?? options).imageCount > 0 ? <p>{(selected ?? options).imageCount} attached images</p> : null}
          {!selected ? <p role="status">This request is no longer pending.</p> : null}
          {selectedRunning ? <p role="status">This request has started and can no longer be changed.</p> : null}
          {selected?.error ? <p role="alert" className="settings-result error">{selected.error}</p> : null}
          {selected?.kind === "command" && selected.status === "failed" ? <p>Check what happened before removing this command and entering it again.</p> : null}
          <div className="queued-options-actions">
            {selected && canEditPendingMessage(selected) ? <Button variant="outline" disabled={!connection}
              onClick={() => { setEditing(selected); setOptions(undefined); }}><Pencil />Edit message</Button> : null}
            {selected && !selectedRunning ? <>
              <Button variant="outline" disabled={reorderDisabled || selectedIndex <= 0}
                onClick={() => moveBy(selected.id, -1)}><ArrowUp />Move earlier</Button>
              <Button variant="outline" disabled={reorderDisabled || selectedIndex === orderedItems.length - 1}
                onClick={() => moveBy(selected.id, 1)}><ArrowDown />Move later</Button>
              <Button variant="outline" disabled={!connection || remove.isPending}
                onClick={() => remove.mutate(selected.id, { onSuccess: () => setOptions((current) => current?.id === selected.id ? undefined : current) })}><X />Remove</Button>
            </> : null}
            {actionError ? <p className="settings-result error" role="alert">{actionError.message}</p> : null}
            <Button variant="secondary" onClick={() => setOptions(undefined)}>Close</Button>
          </div>
        </DialogContent>
      </Dialog> : null}
      {editing ? <QueuedMessageEditor key={`${sessionId}:${editing.id}`} sessionId={sessionId}
        initial={editing} current={items.find((item) => item.id === editing.id)}
        onClose={() => setEditing(undefined)} /> : null}
    </section>
  );
}

export function orderPendingWorkItems(
  items: readonly PendingWorkItem[],
  ids: readonly string[],
): readonly PendingWorkItem[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const ordered: PendingWorkItem[] = [];
  for (const id of ids) {
    const item = byId.get(id);
    if (!item) return items;
    ordered.push(item);
  }
  return ordered.length === items.length ? ordered : items;
}

function sameOrder(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

export function canSendPendingMessageNow(
  item: PendingWorkItem,
  interrupting: boolean,
  pendingItemActive: boolean,
): boolean {
  return item.kind === "message"
    && item.status !== "sending"
    && interrupting
    && !pendingItemActive;
}

export function reorderPendingWorkIds(
  items: readonly Pick<PendingWorkItem, "id">[],
  id: string,
  targetId: string,
  after: boolean,
): string[] | undefined {
  const ids = items.map((item) => item.id);
  const from = ids.indexOf(id);
  if (from < 0 || id === targetId) return undefined;
  ids.splice(from, 1);
  const target = ids.indexOf(targetId);
  if (target < 0) return undefined;
  ids.splice(target + (after ? 1 : 0), 0, id);
  return ids.every((value, index) => value === items[index]?.id) ? undefined : ids;
}
