import type { Project } from "@promi/protocol";

import { AppError } from "../transport/errors.js";

/** Host-resolved identity only. Never accept caller roles from tool arguments. */
export interface ChatCreationCaller {
  id: string;
  main: boolean;
  regular: boolean;
  temporary: boolean;
  automation: boolean;
  project?: { id: string; role: "coordinator" | "thread" };
}

export interface ChatCreationTarget {
  projectId?: string;
  parentChatId?: string;
}

/** Validate the whole batch before approval/mutation; true means one approval is required. */
export function chatCreationsRequireApproval(
  caller: ChatCreationCaller,
  requests: readonly ChatCreationTarget[],
  projects: readonly Project[],
): boolean {
  let approval = false;
  for (const request of requests) {
    if (request.projectId !== undefined) {
      if (request.parentChatId !== undefined) {
        throw new AppError("invalid_request", "Use projectId or parentChatId, not both");
      }
      if (!projects.some((project) => project.id === request.projectId && !project.archived)) {
        throw new AppError("invalid_request", "Active project not found");
      }
      if (caller.temporary || caller.automation || (!caller.main && !caller.regular)) {
        throw new AppError("invalid_request", "Only Main Chat or lasting regular chats can create project threads");
      }
    }
    if (request.parentChatId !== undefined) {
      if (request.parentChatId !== caller.id) {
        throw new AppError("invalid_request", `parentChatId must be this chat's own ID (${caller.id}); a chat can only start its own sub-threads`);
      }
      if (!caller.regular || caller.main || caller.temporary || caller.automation || caller.project) {
        throw new AppError("invalid_request", "Only a regular chat outside projects can start sub-threads; project chats create project threads instead");
      }
    }
    const ownActiveProject = request.projectId !== undefined && caller.project?.role === "coordinator" &&
      caller.project.id === request.projectId;
    if (caller.temporary || caller.automation || (!caller.main && !ownActiveProject)) approval = true;
  }
  return approval;
}
