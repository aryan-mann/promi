import { randomUUID } from "node:crypto";
import { replicatedState, type Readable } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { PresentationSnapshot, SelectionResult } from "@promi/protocol";
import { AppError } from "./errors.js";
import { ChordStateMirror } from "./chord-state.js";
import type { SessionPresentation } from "./session-presentation.js";

export interface PresentationDemand<R> {
  readonly runtime: R;
  readonly closed: Promise<void>;
  release(): Promise<void>;
}
export interface PresentationAttachment<R> {
  readonly capability: SessionPresentation;
  readonly demand: PresentationDemand<R>;
  readonly ended: AbortSignal;
}

/** Product selection ownership, independent of RPC/call lifetime and of model execution. */
export class PresentationController<R> {
  private readonly source;
  readonly state: Readable<PresentationSnapshot>;
  private readonly mirror: ChordStateMirror<PresentationSnapshot>;
  private current: (PresentationAttachment<R> & { stop: AbortController }) | undefined;
  private closed = false;
  private selectionGeneration = 0;
  private readonly selections = new Set<Promise<SelectionResult>>();
  private readonly retirements = new Set<Promise<void>>();
  private readonly nativeMoves = new Set<Promise<void>>();

  constructor(readonly serverId: string, private readonly host: {
    acquire(id: string): Promise<PresentationDemand<R>>;
    capture(runtime: R, capability: SessionPresentation): void;
    onError(error: unknown): void;
  }) {
    this.source = replicatedState<PresentationSnapshot>({ serverId, revision: 0, attachment: null });
    this.mirror = new ChordStateMirror(this.source, host.onError);
    this.state = this.mirror;
  }

  /** Latest navigation wins publication, without cancelling already admitted acquisition work. */
  select(target: string | (() => Promise<string>), signal?: AbortSignal): Promise<SelectionResult> {
    const generation = ++this.selectionGeneration;
    const assertSelected = () => {
      this.assertOpen(); signal?.throwIfAborted();
      if (generation !== this.selectionGeneration) {
        throw new AppError("invalid_request", "This conversation selection was superseded");
      }
    };
    const next = (async () => {
      assertSelected();
      const id = typeof target === "string" ? target : await target();
      assertSelected();
      return this.move(id, undefined, signal, assertSelected);
    })();
    this.selections.add(next);
    void next.then(() => this.selections.delete(next), () => this.selections.delete(next));
    return next;
  }
  attachment(sessionId: string, attachmentId: string): PresentationAttachment<R> {
    this.assertOpen();
    const current = this.current;
    if (!current || current.capability.sessionId !== sessionId || current.capability.attachmentId !== attachmentId) {
      throw new AppError("invalid_request", "This conversation view is no longer attached");
    }
    return current;
  }
  detach(attachmentId: string): void {
    this.assertOpen();
    // Late cleanup is intentionally a no-op, never a detach of the replacement.
    if (this.current?.capability.attachmentId !== attachmentId) return;
    const old = this.current;
    this.current = undefined;
    this.publish();
    this.retire(old);
  }
  async close(): Promise<void> {
    if (!this.closed) {
      this.closed = true;
      const old = this.current;
      this.current = undefined;
      this.publish();
      if (old) this.retire(old);
      this.mirror.close();
    }
    await Promise.allSettled(this.selections);
    await Promise.allSettled(this.nativeMoves);
    await Promise.all(this.retirements);
  }
  private assertOpen(): void {
    if (this.closed) throw new AppError("invalid_request", "This connection is closed");
  }
  private async move(id: string, expected?: SessionPresentation, signal?: AbortSignal, assertSelected?: () => void): Promise<SelectionResult> {
    this.assertOpen(); expected?.assertCurrent(); signal?.throwIfAborted();
    const demand = await this.host.acquire(id);
    let committed = false;
    try {
      this.assertOpen(); expected?.assertCurrent(); signal?.throwIfAborted(); assertSelected?.();
      const stop = new AbortController();
      const capability: SessionPresentation = {
        sessionId: id,
        attachmentId: randomUUID(),
        assertCurrent: () => {
          this.assertOpen();
          if (this.current?.capability !== capability) throw new AppError("invalid_request", "This conversation view is no longer attached");
        },
        // Not queued behind explicit selection: native transactions own their own claims and ALS.
        attachSession: (target) => {
          const move = this.move(target, capability).then(() => {});
          this.nativeMoves.add(move);
          void move.then(() => this.nativeMoves.delete(move), () => this.nativeMoves.delete(move));
          return move;
        },
      };
      this.host.capture(demand.runtime, capability);
      const old = this.current;
      this.current = { capability, demand, ended: stop.signal, stop };
      committed = true;
      this.publish();
      if (old) this.retire(old);
      void demand.closed.then(() => {
        if (this.current?.capability === capability) this.detach(capability.attachmentId);
      }).catch(this.host.onError);
      return { revision: this.source.value.revision, attachment: { serverId: this.serverId, sessionId: id, attachmentId: capability.attachmentId } };
    } finally {
      if (!committed) await demand.release();
    }
  }
  private publish(): void {
    const capability = this.current?.capability;
    this.source.replace(BACKGROUND_CONTEXT, {
      serverId: this.serverId,
      revision: this.source.value.revision + 1,
      attachment: capability ? { serverId: this.serverId, sessionId: capability.sessionId, attachmentId: capability.attachmentId } : null,
    });
  }
  private retire(attachment: PresentationAttachment<R> & { stop: AbortController }): void {
    attachment.stop.abort();
    // Publication returns before source release; release may depend on this very native command.
    const retirement = Promise.resolve().then(() => attachment.demand.release()).catch(this.host.onError);
    this.retirements.add(retirement);
    void retirement.finally(() => this.retirements.delete(retirement));
  }
}
