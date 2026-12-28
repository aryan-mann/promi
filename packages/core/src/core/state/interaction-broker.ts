import { randomUUID } from "node:crypto";
import { isUnattended } from "../security/unattended.js";
import { ActionCards } from "./action-cards.js";

import {
  appInteractionSchema,
  extensionUiNotificationSchema,
  extensionUiStatusSchema,
  extensionUiWidgetSchema,
  type AppInteraction,
  type AppInteractionResponse,
  type ExtensionUiNotification,
  type ExtensionUiStatus,
  type ExtensionUiWidget,
  type VaultKeySelection, type VaultHostApproval,
} from "@promi/protocol";

export type NewAppInteraction = AppInteraction extends infer T
  ? T extends { id: string }
    ? T extends { kind: "action_card" } ? never : Omit<T, "id">
    : never
  : never;

type CancelledOutcome = { readonly status: "cancelled" };
export type AppInteractionOutcome =
  | { readonly status: "submitted"; readonly kind: "vault_input"; readonly reference: string }
  | { readonly status: "submitted"; readonly kind: "credential_select"; readonly selection: VaultKeySelection; readonly hostApproval?: VaultHostApproval }
  | { readonly status: "submitted"; readonly kind: "select"; readonly value: string }
  | { readonly status: "submitted"; readonly kind: "confirm"; readonly confirmed: boolean }
  | { readonly status: "submitted"; readonly kind: "input"; readonly value: string }
  | { readonly status: "submitted"; readonly kind: "editor"; readonly value: string }
  | { readonly status: "submitted"; readonly kind: "model_selection"; readonly modelRef: string }
  | { readonly status: "submitted"; readonly kind: "ui"; readonly value: unknown }
  | { readonly status: "cancelled" };

type OutcomeFor<T extends NewAppInteraction> = T extends { kind: infer K }
  ? Extract<AppInteractionOutcome, { kind: K }> | CancelledOutcome
  : never;

interface PendingInteraction {
  readonly request: AppInteraction;
  readonly resolve: (outcome: AppInteractionOutcome) => void;
  readonly reject: (error: Error) => void;
  readonly signal?: AbortSignal;
  readonly onAbort?: () => void;
}

/**
 * Bridges parked core work to typed, renderer-owned interactions.
 *
 * The broker carries data and completion only; it knows nothing about React or Pi tools. A caller
 * opens a typed request and awaits the result, app state publishes the pending request, and the
 * authenticated HTTP boundary feeds a validated response back in.
 */
export class InteractionBroker {
  private readonly pending = new Map<string, PendingInteraction>();
  private readonly notifications = new Map<string, ExtensionUiNotification>();
  private readonly notificationTimers = new Map<string, NodeJS.Timeout>();
  private readonly statuses = new Map<string, ExtensionUiStatus>();
  private readonly widgets = new Map<string, ExtensionUiWidget>();
  private readonly listeners = new Set<() => void>();

  readonly actions = new ActionCards(() => this.publish());

  snapshot(): AppInteraction[] {
    const ordinary = [...this.pending.values()].map(({ request }) => {
      if (request.kind === "select") return { ...request, options: [...request.options] };
      if (request.kind === "credential_select") return structuredClone(request);
      if (request.kind === "confirm") {
        return {
          ...request,
          ...(request.lifecycle ? { lifecycle: { ...request.lifecycle } } : {}),
          ...(request.details ? { details: { ...request.details } } : {}),
        };
      }
      if (request.kind === "debug") {
        return {
          ...request,
          activeTools: [...request.activeTools],
          tools: request.tools.map((tool) => ({ ...tool })),
        };
      }
      return { ...request };
    });
    return [...ordinary, ...this.actions.snapshot()];
  }

  extensionUiSnapshot(): {
    notifications: ExtensionUiNotification[];
    statuses: ExtensionUiStatus[];
    widgets: ExtensionUiWidget[];
  } {
    return {
      notifications: [...this.notifications.values()].map((notification) => ({ ...notification })),
      statuses: [...this.statuses.values()].map((status) => ({ ...status })),
      widgets: [...this.widgets.values()].map((widget) => ({ ...widget, lines: [...widget.lines] })),
    };
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  notify(
    sessionId: string,
    message: string,
    level: "info" | "warning" | "error" = "info",
  ): void {
    const now = Date.now();
    const notification = extensionUiNotificationSchema.parse({
      id: randomUUID(),
      sessionId,
      message: boundedText(message, 10_000, "Notification"),
      level,
      createdAt: now,
      expiresAt: now + 5 * 60_000,
    });
    this.notifications.set(notification.id, notification);
    const timer = setTimeout(() => {
      this.notificationTimers.delete(notification.id);
      if (!this.notifications.delete(notification.id)) return;
      this.publish();
    }, notification.expiresAt - now);
    timer.unref();
    this.notificationTimers.set(notification.id, timer);
    this.publish();
  }

  setStatus(sessionId: string, key: string, text: string | undefined): void {
    const id = keyedSurfaceId(sessionId, key);
    if (text === undefined || text.trim().length === 0) {
      if (this.statuses.delete(id)) this.publish();
      return;
    }
    const status = extensionUiStatusSchema.parse({
      sessionId,
      key: boundedText(key, 256, "extension"),
      text: boundedText(text, 2_000, "Status"),
    });
    this.statuses.set(id, status);
    this.publish();
  }

  setWidget(
    sessionId: string,
    key: string,
    lines: readonly string[] | undefined,
    placement: "aboveEditor" | "belowEditor" = "aboveEditor",
  ): void {
    const id = keyedSurfaceId(sessionId, key);
    if (!lines) {
      if (this.widgets.delete(id)) this.publish();
      return;
    }
    const widget = extensionUiWidgetSchema.parse({
      sessionId,
      key: boundedText(key, 256, "extension"),
      lines: lines.slice(0, 100).map((line) => line.slice(0, 2_000)),
      placement,
    });
    this.widgets.set(id, widget);
    this.publish();
  }

  request<T extends NewAppInteraction>(request: T, signal?: AbortSignal): Promise<OutcomeFor<T>> {
    try { return this.requestWithId(request, signal).completed; }
    catch (error) { return Promise.reject(error); }
  }

  /** Domain owners may correlate a private submission without publishing its response. */
  requestWithId<T extends NewAppInteraction>(request: T, signal?: AbortSignal): { id: string; completed: Promise<OutcomeFor<T>> } {
    if (isUnattended()) throw new Error("This check runs unattended; user input or approval is unavailable");
    if (signal?.aborted) throw new DOMException("Interaction aborted", "AbortError");

    const id = randomUUID();
    const validated = appInteractionSchema.parse({ ...request, id });
    if (validated.kind === "action_card") throw new Error("Use the action owner to offer a card");
    const complete = new Promise<AppInteractionOutcome>((resolve, reject) => {
      const onAbort = signal
        ? (): void => {
            const pending = this.take(id);
            pending?.reject(new DOMException("Interaction aborted", "AbortError"));
          }
        : undefined;
      if (onAbort) signal?.addEventListener("abort", onAbort, { once: true });
      this.pending.set(id, {
        request: validated,
        resolve,
        reject,
        ...(signal ? { signal } : {}),
        ...(onAbort ? { onAbort } : {}),
      });
    });
    this.publish();
    return { id, completed: complete as Promise<OutcomeFor<T>> };
  }

  respond(response: AppInteractionResponse): void {
    if (response.kind === "action_card") { this.actions.start(response.interactionId); return; }
    if (response.kind === "cancel" && this.actions.has(response.interactionId)) { this.actions.cancel(response.interactionId); return; }
    const pending = this.pending.get(response.interactionId);
    if (!pending) throw new Error("This interaction is no longer waiting for a response");

    if (response.kind === "cancel") {
      this.take(response.interactionId)?.resolve({ status: "cancelled" });
      return;
    }

    if (pending.request.kind !== response.kind) {
      throw new Error("Interaction response kind does not match the pending request");
    }
    if (response.kind === "credential_select" && pending.request.kind === "credential_select") {
      // An old picker only approved a destination, never a change to key-wide permissions.
      const declared = pending.request.details.access?.hosts;
      if (JSON.stringify(declared) !== JSON.stringify(response.hostApproval?.hosts)) throw new Error("Review the current key permissions before approving.");
      this.take(response.interactionId)?.resolve({ status: "submitted", kind: "credential_select", selection: response.selection, hostApproval: response.hostApproval });
      return;
    }
    if (response.kind === "vault_input" && pending.request.kind === "vault_input") {
      this.take(response.interactionId)?.resolve({ status: "submitted", kind: "vault_input", reference: response.reference });
      return;
    }
    if (response.kind === "select" && pending.request.kind === "select") {
      if (!pending.request.options.includes(response.value)) {
        throw new Error("The selected value was not offered by this interaction");
      }
      this.take(response.interactionId)?.resolve({ status: "submitted", kind: response.kind, value: response.value });
      return;
    }
    if (response.kind === "confirm" && pending.request.kind === "confirm") {
      this.take(response.interactionId)?.resolve({
        status: "submitted",
        kind: response.kind,
        confirmed: response.confirmed,
      });
      return;
    }
    if (response.kind === "input" && pending.request.kind === "input") {
      this.take(response.interactionId)?.resolve({ status: "submitted", kind: response.kind, value: response.value });
      return;
    }
    if (response.kind === "editor" && pending.request.kind === "editor") {
      this.take(response.interactionId)?.resolve({ status: "submitted", kind: response.kind, value: response.value });
      return;
    }
    if (response.kind === "ui" && pending.request.kind === "ui") {
      this.take(response.interactionId)?.resolve({ status: "submitted", kind: "ui", value: response.value });
      return;
    }
    if (response.kind === "model_selection" && pending.request.kind === "model_selection") {
      this.take(response.interactionId)?.resolve({
        status: "submitted",
        kind: response.kind,
        modelRef: response.modelRef,
      });
      return;
    }
    throw new Error("Unsupported interaction response");
  }

  /** Stop current requests without removing unrelated status/notification presentation. */
  cancelRequests(sessionId: string): void {
    this.actions.cancelChat(sessionId);
    for (const [id, pending] of this.pending) {
      if (pending.request.sessionId !== sessionId) continue;
      this.take(id)?.resolve({ status: "cancelled" });
    }
  }

  cancelSession(sessionId: string): void {
    this.cancelRequests(sessionId);
    let changed = false;
    for (const notification of this.notifications.values()) {
      if (notification.sessionId !== sessionId) continue;
      this.notifications.delete(notification.id);
      const timer = this.notificationTimers.get(notification.id);
      if (timer) clearTimeout(timer);
      this.notificationTimers.delete(notification.id);
      changed = true;
    }
    for (const [id, status] of this.statuses) {
      if (status.sessionId !== sessionId) continue;
      this.statuses.delete(id);
      changed = true;
    }
    for (const [id, widget] of this.widgets) {
      if (widget.sessionId !== sessionId) continue;
      this.widgets.delete(id);
      changed = true;
    }
    if (changed) this.publish();
  }

  close(): void {
    this.actions.close();
    for (const id of [...this.pending.keys()]) {
      this.take(id)?.resolve({ status: "cancelled" });
    }
    for (const timer of this.notificationTimers.values()) clearTimeout(timer);
    this.notificationTimers.clear();
    this.notifications.clear();
    this.statuses.clear();
    this.widgets.clear();
    this.listeners.clear();
  }

  private take(id: string): PendingInteraction | undefined {
    const pending = this.pending.get(id);
    if (!pending) return undefined;
    this.pending.delete(id);
    if (pending.onAbort) pending.signal?.removeEventListener("abort", pending.onAbort);
    this.publish();
    return pending;
  }

  private publish(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // A presentation subscriber cannot prevent a waiting core operation from completing.
      }
    }
  }
}

function keyedSurfaceId(sessionId: string, key: string): string {
  return `${sessionId}\u0000${key}`;
}

function boundedText(value: string, limit: number, fallback: string): string {
  const text = value.trim() || fallback;
  return text.length <= limit ? text : text.slice(0, limit);
}
