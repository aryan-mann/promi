import { removeChatResource } from "@promi/client";
import type { ChatResource, CoreStateEnvelope } from "@promi/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, FileText, Link2, X } from "lucide-react";
import { useCallback, useState } from "react";

import { chatStateOptions, invalidateCoreState, useCoreConnection } from "../app-state-query.js";
import { useOptionalCanvas } from "../canvas/actions.js";
import { ComposerChip } from "./ComposerChip.js";
import { MenuSurface } from "./ComposerChatChip.js";
import { Button } from "./ui/button.js";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "./ui/popover.js";

/** "{n} links" above the composer; hidden until the chat has links for its current work. */
export function ChatResourcesControl({ sessionId }: { sessionId: string | undefined }) {
  const connection = useCoreConnection();
  const selectResources = useCallback(
    (envelope: Extract<CoreStateEnvelope, { section: "chats" }>) =>
      envelope.state.chats.find((chat) => chat.id === sessionId)?.resources,
    [sessionId],
  );
  const { data: resources } = useQuery({ ...chatStateOptions(connection), select: selectResources });
  const [open, setOpen] = useState(false);
  if (!resources || resources.length === 0) return null;

  const label = chatResourcesLabel(resources.length);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      {/* Opens on hover like every other composer chip; a click or keyboard still toggles it. */}
      <PopoverTrigger
        openOnHover
        delay={60}
        closeDelay={180}
        data-semantic-id="chat-resources-trigger"
        aria-label={`${label} for this chat`}
        title="Links for this chat"
        render={<ComposerChip icon={Link2} disclosure>{label}</ComposerChip>}
      />
      <PopoverContent
        side="top"
        align="end"
        sideOffset={6}
        className="composer-chat-popup"
        data-semantic-id="chat-resources"
      >
        <MenuSurface from="below" className="chat-resources-popover">
          <PopoverTitle className="chat-resources-title">Links</PopoverTitle>
          <ChatResourceList sessionId={sessionId} resources={resources} onOpened={() => setOpen(false)} />
        </MenuSurface>
      </PopoverContent>
    </Popover>
  );
}

export function chatResourcesLabel(count: number): string {
  return count === 1 ? "1 link" : `${String(count)} links`;
}

/** Local resources are absolute paths that open in the canvas; everything else is a web URL. */
export function isLocalChatResource(resource: Pick<ChatResource, "uri">): boolean {
  return resource.uri.startsWith("/");
}

export function ChatResourceList({
  sessionId,
  resources,
  onOpened,
}: {
  sessionId: string | undefined;
  resources: readonly ChatResource[];
  onOpened(): void;
}) {
  return (
    <ul className="chat-resources-list">
      {resources.map((resource) => (
        <li key={resource.uri} className="chat-resource-row">
          <ChatResourceLink resource={resource} onOpened={onOpened} />
          {sessionId ? <RemoveChatResourceButton sessionId={sessionId} resource={resource} /> : null}
        </li>
      ))}
    </ul>
  );
}

/** Removes the link straight away; the assistant can add it back if it is still needed. */
function RemoveChatResourceButton({ sessionId, resource }: { sessionId: string; resource: ChatResource }) {
  const connection = useCoreConnection();
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: () => {
      if (!connection) throw new Error("Promi is not connected");
      return removeChatResource(connection, sessionId, resource.uri);
    },
    onSuccess: () => {
      if (connection) void invalidateCoreState(queryClient, connection, "chats");
    },
  });
  return (
    <Button
      unstyled
      type="button"
      className="chat-resource-remove"
      data-semantic-id="chat-resource-remove"
      title={remove.isError ? "Could not remove this link. Try again." : "Remove link"}
      aria-label={`Remove ${resource.title}`}
      disabled={!connection || remove.isPending}
      onClick={() => remove.mutate()}
    >
      <X aria-hidden="true" />
    </Button>
  );
}

function ChatResourceLink({ resource, onOpened }: { resource: ChatResource; onOpened(): void }) {
  const canvas = useOptionalCanvas();
  const body = (
    <>
      {isLocalChatResource(resource)
        ? <FileText aria-hidden="true" />
        : <ExternalLink aria-hidden="true" />}
      <span className="chat-resource-text">
        <strong>{resource.title}</strong>
        <span>{resource.description}</span>
      </span>
    </>
  );
  // Rows stay one line each, so the full text and destination live in the tooltip.
  const tooltip = `${resource.title}\n${resource.description}\n${resource.uri}`;
  if (!isLocalChatResource(resource)) {
    return (
      <a
        className="chat-resource-link"
        data-semantic-id="chat-resource"
        href={resource.uri}
        target="_blank"
        rel="noopener noreferrer"
        title={tooltip}
        onClick={onOpened}
      >
        {body}
      </a>
    );
  }
  if (!canvas) {
    return (
      <span className="chat-resource-link unavailable" data-semantic-id="chat-resource" title={tooltip}>
        {body}
      </span>
    );
  }
  return (
    <Button
      unstyled
      type="button"
      className="chat-resource-link"
      data-semantic-id="chat-resource"
      title={tooltip}
      aria-label={`Open ${resource.title}`}
      onClick={() => {
        canvas.openPath(resource.uri);
        onOpened();
      }}
    >
      {body}
    </Button>
  );
}
