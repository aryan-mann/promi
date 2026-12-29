import type { ChatMetadata, ChatUpdate, CoreStateEnvelope } from "@promi/protocol";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Archive, ArchiveRestore, Pin, PinOff, Unplug } from "lucide-react";
import { useCallback, type ReactNode } from "react";

import { chatStateOptions, settingsStateOptions, useCoreConnection } from "../app-state-query.js";
import { pluginContributionsOptions } from "../canvas/plugin-contributions.js";
import { PluginPagePermissionView } from "../canvas/PluginPagePermission.js";
import { ViewerFrame } from "../canvas/PluginFileViewer.js";
import { ChatInfoDialog, chatDetailsOptions } from "../components/ChatInfoDialog.js";
import { RefreshRequiredBanner } from "../components/RefreshRequiredBanner.js";
import { Button } from "../components/ui/button.js";
import { ComposerNavButton } from "../components/WorkspaceNavigation.js";
import { useMobileLayout } from "../use-mobile-layout.js";

const selectRevision = ({ revision }: { revision: number }) => revision;

/** The route reserves the body even before metadata arrives. Nothing here mounts a conversation or a canvas. */
export function ChatSurface({ id, status, update, onArchive, onRestore }: {
  id: string;
  status: "connecting" | "connected" | "reconnecting" | "refresh";
  update(id: string, patch: ChatUpdate): Promise<boolean>;
  onArchive(id: string): void;
  onRestore(id: string): void;
}) {
  const mobile = useMobileLayout();
  const connection = useCoreConnection();
  const selectChat = useCallback(({ state }: Extract<CoreStateEnvelope, { section: "chats" }>) =>
    state.chats.find(item => item.id === id), [id]);
  const chats = useQuery({ ...chatStateOptions(connection), select: selectChat, placeholderData: undefined });
  const chat = chats.data;
  const pinLabel = chat?.pinned ? "Unpin" : "Pin";
  const archiveLabel = chat?.archived ? "Restore" : "Archive";
  const available = status === "connected" && !chats.error;
  return (
    <main className="chat chat-surface" data-semantic-id="chat-surface" data-testid="chat-surface">
      <header className="chat-head" data-semantic-id="chat-surface-header">
        {mobile ? <ComposerNavButton /> : null}
        <ChatInfoDialog chat={chat} fallbackTitle="Linked chat"
          onEmojiChange={available ? emoji => void update(id, { emoji }) : undefined} />
      </header>
      {chat?.surface ? <div className="chat-head-actions">
        {!chat.archived ? <Button variant="ghost" size="icon-sm" disabled={!available} title={pinLabel} aria-label={pinLabel}
          onClick={() => void update(id, { pinned: !chat.pinned })}>
          {chat.pinned ? <PinOff /> : <Pin />}
        </Button> : null}
        <Button variant="ghost" size="icon-sm" disabled={!available} title={archiveLabel} aria-label={archiveLabel}
          onClick={() => chat.archived ? onRestore(id) : onArchive(id)}>
          {chat.archived ? <ArchiveRestore /> : <Archive />}
        </Button>
      </div> : null}
      {status === "refresh" ? <SurfaceState><RefreshRequiredBanner /></SurfaceState>
        : status === "reconnecting" ? <SurfaceState>Offline. Reconnecting to Promi…</SurfaceState>
        : chats.error ? <SurfaceState retry={() => void chats.refetch()}>Couldn’t load this chat.</SurfaceState>
        : status === "connecting" || chats.isPending ? <SurfaceState>Opening chat…</SurfaceState>
        : !chat?.surface || !connection ? <SurfaceState retry={() => void chats.refetch()}>This linked chat is unavailable.</SurfaceState>
        : chat.archived ? <SurfaceState>This chat is archived. Restore it to connect.</SurfaceState>
        : <SurfacePage key={JSON.stringify([connection.serverId, connection.httpOrigin, chat.surface.provider, chat.surface.page])} chat={chat} />}
    </main>
  );
}

function SurfacePage({ chat }: { chat: ChatMetadata }) {
  const connection = useCoreConnection();
  const target = useQuery({ ...chatDetailsOptions(connection, chat.id, true), select: details => details.surfaceTarget });
  const settings = useQuery({ ...settingsStateOptions(connection), select: selectRevision, placeholderData: undefined });
  // Unrelated Settings edits shouldn't tear down an approved frame while its generation is rechecked.
  const pages = useQuery({ ...pluginContributionsOptions(connection, settings.data), placeholderData: keepPreviousData });
  const contribution = pages.data?.find(page => page.kind === "chatSurface" &&
    page.plugin === chat.surface?.provider && page.id === chat.surface.page);
  if (settings.error || pages.error) return <SurfaceState retry={() => void (settings.error ? settings : pages).refetch()}>
    Couldn’t check the plugin for this chat.
  </SurfaceState>;
  if (pages.isPending) return <SurfaceState>Checking plugin…</SurfaceState>;
  if (!contribution) return <SurfaceState retry={() => void pages.refetch()}>
    <bdi>{chat.surface?.provider}</bdi> is off or no longer offers this view. Check Settings → Plugins.
  </SurfaceState>;
  if (target.isPending) return <SurfaceState>Checking linked target…</SurfaceState>;
  if (target.error || !target.data) return <SurfaceState retry={() => void target.refetch()}>Couldn’t verify this link’s original target.</SurfaceState>;
  return <PluginPagePermissionView key={contribution.generation} chat={{ ...chat, surfaceTarget: target.data }} contribution={contribution}>
    {(view, disconnect) => <>
      <Button className="surface-disconnect" variant="outline" size="sm" onClick={disconnect}>
        <Unplug />Disconnect
      </Button>
      <ViewerFrame key={view.page.accessToken} chatId={chat.id} view={view} title={chat.title} />
    </>}
  </PluginPagePermissionView>;
}

function SurfaceState({ children, retry }: { children: ReactNode; retry?(): void }) {
  return <div className="surface-state" role={retry ? "alert" : "status"}>
    <div>{children}</div>
    {retry ? <Button variant="outline" size="sm" onClick={retry}>Try again</Button> : null}
  </div>;
}
