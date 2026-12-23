import { randomUUID } from "node:crypto";

import {
  interruptibleOperationSchema,
  type InterruptibleOperation,
} from "@promi/protocol";

export type NewInterruptibleOperation = Omit<InterruptibleOperation, "id">;
export type OperationCancellationReason = "user_message" | "session_disposed" | "shutdown";

export type InterruptibleOperationOutcome<T> =
  | { readonly status: "completed"; readonly value: T; readonly endedAt: number }
  | {
      readonly status: "cancelled";
      readonly reason: OperationCancellationReason;
      readonly endedAt: number;
    };

interface ActiveOperation {
  readonly operation: InterruptibleOperation;
  readonly controller: AbortController;
}

/**
 * Tracks long-running pieces of an agent turn that can be interrupted without aborting the turn.
 *
 * Tool implementations still own their domain result. The broker only publishes presentation
 * state, supplies a scoped abort signal, and reports whether work completed or was interrupted.
 */
export class InterruptibleOperationBroker {
  private readonly active = new Map<string, ActiveOperation>();
  private readonly listeners = new Set<() => void>();

  snapshot(): InterruptibleOperation[] {
    return [...this.active.values()].map(({ operation }) => ({ ...operation }));
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  hasSession(sessionId: string): boolean {
    return [...this.active.values()].some(({ operation }) => operation.sessionId === sessionId);
  }

  async run<T>(
    request: NewInterruptibleOperation,
    execute: (signal: AbortSignal) => Promise<T>,
    parentSignal?: AbortSignal,
  ): Promise<InterruptibleOperationOutcome<T>> {
    if (parentSignal?.aborted) throw abortError(parentSignal);

    const id = randomUUID();
    const operation = interruptibleOperationSchema.parse({ ...request, id });
    const controller = new AbortController();
    this.active.set(id, { operation, controller });
    this.publish();

    const signal = parentSignal ? AbortSignal.any([controller.signal, parentSignal]) : controller.signal;
    try {
      const value = await execute(signal);
      if (controller.signal.aborted) {
        return {
          status: "cancelled",
          reason: cancellationReason(controller.signal),
          endedAt: Date.now(),
        };
      }
      return { status: "completed", value, endedAt: Date.now() };
    } catch (error) {
      if (controller.signal.aborted) {
        return {
          status: "cancelled",
          reason: cancellationReason(controller.signal),
          endedAt: Date.now(),
        };
      }
      throw error;
    } finally {
      this.active.delete(id);
      this.publish();
    }
  }

  cancelSession(sessionId: string, reason: OperationCancellationReason): number {
    let cancelled = 0;
    for (const { operation, controller } of this.active.values()) {
      if (operation.sessionId !== sessionId || controller.signal.aborted) continue;
      controller.abort(reason);
      cancelled += 1;
    }
    return cancelled;
  }

  close(): void {
    for (const { controller } of this.active.values()) {
      if (!controller.signal.aborted) controller.abort("shutdown" satisfies OperationCancellationReason);
    }
    this.listeners.clear();
  }

  private publish(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // Presentation subscribers cannot affect operation completion.
      }
    }
  }
}

function cancellationReason(signal: AbortSignal): OperationCancellationReason {
  return signal.reason === "session_disposed" || signal.reason === "shutdown" ? signal.reason : "user_message";
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new DOMException("Operation aborted", "AbortError");
}
