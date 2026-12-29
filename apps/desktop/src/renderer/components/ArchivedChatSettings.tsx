import type { ChatMetadata, CoreStateEnvelope } from "@promi/protocol";
import { useQuery } from "@tanstack/react-query";
import { ArchiveRestore, Trash2 } from "lucide-react";
import { useState } from "react";

import { chatStateOptions, useCoreConnection } from "../app-state-query.js";
import { ArchivePagination, archivePage, type ArchivePaging } from "./ArchivePagination.js";
import { Button } from "./ui/button.js";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog.js";

const ARCHIVED_CHAT_PAGE_SIZE = 6;

interface ArchivedChatSettingsProps {
  onRestore: (id: string) => void;
  onDelete: (id: string) => void;
  paging: ArchivePaging;
}

const selectArchivedChats = (envelope: Extract<CoreStateEnvelope, { section: "chats" }>) =>
  envelope.state.chats.filter((chat) => chat.archived);

function relativeTime(timestamp: number): string {
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

export function ArchivedChatSettings({ onRestore, onDelete, paging }: ArchivedChatSettingsProps) {
  const connection = useCoreConnection();
  const chatsQuery = useQuery({ ...chatStateOptions(connection), select: selectArchivedChats });
  const [deleteChat, setDeleteChat] = useState<ChatMetadata>();
  const archivedChats = chatsQuery.data;
  const page = archivePage(archivedChats ?? [], chat => chat.title, paging, ARCHIVED_CHAT_PAGE_SIZE);

  return (
    <div className="settings-group" data-semantic-id="archived-chats-settings">
      {chatsQuery.error ? <p className="text-[var(--danger-text)]" role="alert" data-semantic-id="settings-error">{chatsQuery.error.message}</p> : null}
      {!archivedChats && !chatsQuery.error ? <p role="status">Loading archived chats…</p> : null}
      {archivedChats?.length === 0 ? (
        <div className="settings-row settings-row-stack"><div><strong>No archived chats</strong><p>Chats you archive will appear here.</p></div></div>
      ) : null}
      {archivedChats?.length && !page.items.length ? <p className="settings-card-empty">No matching archived chats</p> : null}
      {page.items.length ? (
        <ul className="archived-list">
          {page.items.map((chat) => (
            <li key={chat.id}>
              <div>
                <strong>{chat.title}</strong>
                <small>{relativeTime(chat.lastMessageAt)}</small>
              </div>
              <div className="archived-actions">
                <Button type="button" variant="outline" size="xs" onClick={() => onRestore(chat.id)}><ArchiveRestore />Restore</Button>
                <Button type="button" variant="destructive" size="xs" onClick={() => setDeleteChat(chat)}><Trash2 />Delete</Button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      <ArchivePagination label="archived chats" page={page.page} pages={page.pages} onPageChange={paging.onPageChange} />
      {deleteChat ? (
        <Dialog open onOpenChange={(open) => !open && setDeleteChat(undefined)}>
          <DialogContent className="edit-chat-dialog" showCloseButton={false} data-semantic-id="delete-archived-chat-dialog">
            <form onSubmit={(event) => {
              event.preventDefault();
              onDelete(deleteChat.id);
              setDeleteChat(undefined);
            }}>
              <DialogTitle>Delete chat?</DialogTitle>
              <DialogDescription>{deleteChat.surface
                ? <>This removes the link to “{deleteChat.title}”. It won’t stop the linked process.</>
                : <>“{deleteChat.title}” and its conversation history will be permanently deleted.</>}</DialogDescription>
              <div className="dialog-actions">
                <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
                <Button type="submit" variant="destructive"><Trash2 />Delete</Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}
