import { updateChat } from "@promi/client";
import type { ChatMetadata, CoreStateEnvelope } from "@promi/protocol";
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BringToFront, SendToBack } from "lucide-react";
import { useCallback } from "react";

import {
  bootstrapStateOptions, chatStateOptions, invalidateCoreState, useCoreConnection,
} from "../app-state-query.js";
import { isBackground } from "../chat-organization.js";
import { ChatActionRow } from "./ChatActionSheet.js";
import { ComposerChip } from "./ComposerChip.js";
import { ContextMenuItem } from "./ui/context-menu.js";
import { DropdownMenuItem } from "./ui/dropdown-menu.js";
import { toast } from "./ui/toast.js";

const selectCoordinators = ({ state }: Extract<CoreStateEnvelope, { section: "bootstrap" }>) =>
  state.projects.map(project => project.coordinatorChatId);

export function visibilityAction(chat: ChatMetadata | undefined, coordinators: readonly string[]) {
  if (!chat || chat.kind !== "chat" || chat.surface || chat.automationRun || coordinators.includes(chat.id)) return undefined;
  return isBackground(chat)
    ? { visibility: "foreground", label: "Bring to foreground", Icon: BringToFront } as const
    : { visibility: "background", label: "Move to background", Icon: SendToBack } as const;
}

type Props = { chatId: string } & (
  | { surface: "context" | "options" | "chip" }
  | { surface: "sheet"; onClose(): void }
);

/** Read the current listed chat, not the snapshot held when a mobile sheet opened.
 * Temporary chats are not in this resource. Core rechecks eligibility on every write. */
export function ChatVisibilityAction(props: Props) {
  const { chatId } = props;
  const connection = useCoreConnection();
  const client = useQueryClient();
  const selectChat = useCallback(({ state }: Extract<CoreStateEnvelope, { section: "chats" }>) =>
    state.chats.find(chat => chat.id === chatId), [chatId]);
  const { data: chat } = useQuery({ ...chatStateOptions(connection), select: selectChat });
  const { data: coordinators } = useQuery({ ...bootstrapStateOptions(connection), select: selectCoordinators });
  const action = connection && coordinators && visibilityAction(chat, coordinators);
  const mutationKey = ["chat-visibility", connection?.serverId, chatId];
  const pending = useIsMutating({ mutationKey }) > 0;
  const mutation = useMutation({
    mutationKey,
    mutationFn: async () => {
      if (!connection || !action) throw new Error("Chat unavailable");
      await updateChat(connection, chatId, { visibility: action.visibility });
    },
    onSuccess: () => connection && invalidateCoreState(client, connection, "chats"),
    onError: error => toast.add({ type: "error", title: "Could not change chat visibility", description: error.message }),
  });
  if (!action) return null;
  const { Icon, label } = action;
  const onClick = () => {
    mutation.mutate();
    if (props.surface === "sheet") props.onClose();
  };
  if (props.surface === "chip") return <ComposerChip icon={Icon} disabled={pending} onClick={onClick}>{label}</ComposerChip>;
  if (props.surface === "sheet") return <ChatActionRow icon={Icon} label={label} disabled={pending} onClick={onClick} />;
  const Item = props.surface === "context" ? ContextMenuItem : DropdownMenuItem;
  return <Item className={props.surface === "options" ? "composer-chat-menu-item" : undefined} disabled={pending} onClick={onClick}>
    <Icon aria-hidden="true" /><span>{label}</span>
  </Item>;
}
