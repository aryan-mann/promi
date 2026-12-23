import type { CanvasRequest } from "./types.js";

/**
 * Canvas tabs requested for a chat whose canvas is not on screen yet, such as a plugin's sidebar
 * entry opening in Main Chat. The chat's canvas takes them when it mounts or while it is mounted.
 */
const pending = new Map<string, CanvasRequest[]>();
const listeners = new Set<() => void>();

export function requestCanvasTab(sessionId: string, request: CanvasRequest): void {
  pending.set(sessionId, [...(pending.get(sessionId) ?? []), request]);
  for (const listener of listeners) listener();
}

export function takeCanvasRequests(sessionId: string): CanvasRequest[] {
  const requests = pending.get(sessionId) ?? [];
  pending.delete(sessionId);
  return requests;
}

export function subscribeCanvasRequests(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
