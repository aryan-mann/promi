import type { AttachmentDescriptor } from "@promi/client";

/** Selection policy only; attachment authority remains the product client/server. */
export function serverAttachmentToFollow(input: {
  attachment: AttachmentDescriptor | null | undefined;
  currentClient: boolean;
  selecting: boolean;
  sourceId: string | undefined;
  activeId: string | undefined;
  transitionPending: boolean;
  routeLoading: boolean;
  automationsOpen: boolean;
  followingAttachmentId: string | undefined;
}): AttachmentDescriptor | undefined {
  const { attachment, sourceId } = input;
  if (!input.currentClient || input.selecting || !attachment || !sourceId ||
    sourceId !== input.activeId || sourceId === attachment.sessionId ||
    input.transitionPending || input.routeLoading || input.automationsOpen ||
    input.followingAttachmentId === attachment.attachmentId) return undefined;
  return attachment;
}
