import type { PendingWorkItem } from "@promi/protocol";

export type ComposerSubmitAction = "send" | "steer" | "queue" | "command";
export type ComposerSubmitMode = "default" | "queue" | "steer";

export function hasPendingMessage(items?: readonly PendingWorkItem[]): boolean {
  return items?.some((item) => item.kind === "message" && (item.status === "queued" || item.status === "sending")) ?? false;
}

export function composerSubmitActions({ streaming, command, canSteer, hasQueue }: {
  streaming: boolean;
  command: boolean;
  canSteer: boolean;
  hasQueue: boolean;
}): { primary: ComposerSubmitAction; alternate?: "queue" | "steer" } {
  if (command) return { primary: "command" };
  if (!streaming) return { primary: "send" };
  if (!canSteer) return { primary: "queue" };
  return hasQueue ? { primary: "queue", alternate: "steer" } : { primary: "steer", alternate: "queue" };
}

export function routeComposerSubmit(primary: ComposerSubmitAction, mode: ComposerSubmitMode): "submit" | "steer-default" | "steer-explicit" {
  if (primary === "command" || mode === "queue") return "submit";
  if (mode === "steer") return "steer-explicit";
  return primary === "steer" ? "steer-default" : "submit";
}
