import type { BeginModelOperation, HostModelOperation, TaskId } from "@promi/runtime/native";
import { NativeModels } from "../models/models.js";
import type { PrivateSlotOperation, PrivateSlotScope } from "./private-slots.js";
import { takeNativePrivateSourceProof, issuedPluginOperation } from "./private-plugin-slots.js";
import type { PluginPrivateOperation } from "./plugin-private.js";
import { PrivatePublicationCollector, type NativePrivatePublication } from "./private-publication-proof.js";

const denied = () => new Error("Private task authority unavailable or revoked");
/** Borrowed host-only I/O. Lifetime belongs to the kernel owner, NOT the service callback.
 * Optional value callbacks exist ONLY for genuinely issued private plugin operations;
 * this type/handle never crosses NativePluginHost or any JSON boundary. */
export type RetainedPrivateOperation = Readonly<Omit<PrivateSlotOperation, "dispose"> & Partial<Pick<PluginPrivateOperation, "withSecret" | "assertSafe">>>;
export type PrivateOperationFactory = (scope: Required<Pick<PrivateSlotScope, "signal" | "beforeUse">> & Pick<PrivateSlotScope, "publication">) => Promise<PrivateSlotOperation>;
export type NativeModelSelection = Readonly<Pick<BeginModelOperation, "conversationId" | "purpose" | "model">>;
/** Metadata capture MUST NOT call the inference/private-I/O marker. Native state is
 * observed synchronously, never via a nested Harness commit inside assertFresh. */
export interface NativeSourceGuard {
  readonly signal: AbortSignal;
  assertCurrent(): void;
  assertFresh(): Promise<void>;
  dispose(): void;
}
export type RetainedSourceGuard = Readonly<Omit<NativeSourceGuard, "dispose">>;
interface Capture {
  opening: Promise<RetainedPrivateOperation>;
  reject(error: Error): void;
  operation?: PrivateSlotOperation;
}

/** One table per Harness. Never expose this table/factory to model arguments or plugins. */
export class NativePrivateAuthority {
  #owners = new Map<TaskId, Owner | null>();
  #closed = false;
  constructor(private readonly native: NativeModels, private readonly options: {
    assertModelUse?(taskId: TaskId, selection: NativeModelSelection): void | Promise<void>;
  } = {}) {}

  /** Install ONLY as the real HarnessOptions.beginModelOperation callback. */
  beginModelOperation = async (input: BeginModelOperation): Promise<HostModelOperation> => {
    input = { ...input, ...(input.model ? { model: { ...input.model } } : {}) };
    if (this.#closed || this.#owners.has(input.taskId) || typeof input.beforeUse !== "function") throw denied();
    const taskId = input.taskId;
    const selection: NativeModelSelection = Object.freeze({ conversationId: input.conversationId, purpose: input.purpose,
      ...(input.model ? { model: Object.freeze({ ...input.model }) } : {}) });
    const owner = new Owner(input, () => { this.#owners.set(taskId, null); });
    if (owner.signal.aborted) throw denied();
    this.#owners.set(taskId, owner);
    try {
      const operation = await this.native.beginModelOperation({ ...input, signal: owner.signal, beforeUse: async () => {
        await owner.markUse();
        await this.options.assertModelUse?.(taskId, selection);
        owner.assertCurrent();
      } });
      owner.attach(operation);
      return Object.freeze({ models: operation.models, signal: owner.signal,
        assertCurrent: owner.assertReady, assertFresh: owner.assertFresh, dispose: owner.dispose });
    } catch { owner.dispose(); throw denied(); }
  };

  /** IDs must come from actual native execution. Stable source keys never include revision/ref. */
  acquire(taskId: TaskId, sourceKey: string, factory: PrivateOperationFactory): Promise<RetainedPrivateOperation> {
    const owner = this.#owners.get(taskId);
    if (this.#closed || !owner || !sourceKey) return Promise.reject(denied());
    return owner.acquire(sourceKey, factory);
  }
  /** Called with the genuine native task, before publishing its ENTIRE result envelope.
   * Checks actual captures; a reflected field poisons the owner, not just one projection. */
  async assertSafe(taskId: TaskId, value: unknown): Promise<void> {
    const owner = this.#owners.get(taskId);
    if (this.#closed || !owner) throw denied();
    await owner.assertSafe(value);
  }
  retainSource(taskId: TaskId, sourceKey: string, factory: (signal: AbortSignal) => NativeSourceGuard): RetainedSourceGuard {
    const owner = this.#owners.get(taskId);
    if (this.#closed || !owner || !sourceKey) throw denied();
    return owner.retainSource(sourceKey, factory);
  }
  assertTask(taskId: TaskId, models?: HostModelOperation["models"]): AbortSignal {
    const owner = this.#owners.get(taskId);
    if (this.#closed || !owner || (models !== undefined && !owner.ownsModels(models))) throw denied();
    owner.assertCurrent();
    return owner.signal;
  }
  /** Mark package-owned OAuth/legacy private capture on this EXACT native owner.
   * Returns no Models, credentials or I/O and does not run inference consent. */
  async beforePrivateUse(taskId: TaskId, models: HostModelOperation["models"]): Promise<void> {
    this.assertTask(taskId, models);
    const owner = this.#owners.get(taskId); if (!owner) throw denied();
    await owner.markUse(); this.assertTask(taskId, models);
  }
  /** Open before any private acquisition. View is assertable only after actual I/O teardown. */
  openPublicationSources(taskId: TaskId, models: HostModelOperation["models"]): NativePrivatePublication {
    const owner = this.#owners.get(taskId);
    if (this.#closed || !owner || !models || !owner.ownsModels(models)) throw denied();
    owner.assertCurrent();
    return owner.openPublicationSources();
  }
  revokeTask(taskId: TaskId): void { this.#owners.get(taskId)?.dispose(); }
  close(): void {
    this.#closed = true;
    for (const owner of this.#owners.values()) owner?.dispose();
    this.#owners.clear();
  }
}

class Owner {
  readonly signal: AbortSignal;
  #controller = new AbortController();
  #native?: HostModelOperation;
  #captures = new Map<string, Capture>();
  #sources = new Map<string, { guard: NativeSourceGuard; retained: RetainedSourceGuard }>();
  #openingSource = false;
  #publication?: PrivatePublicationCollector;
  #marker?: Promise<void>;
  #disposed = false;
  constructor(private readonly input: BeginModelOperation, private readonly retired: () => void) {
    this.signal = AbortSignal.any([this.#controller.signal, input.signal]);
    this.signal.addEventListener("abort", this.dispose, { once: true });
    if (this.signal.aborted) this.dispose();
  }
  attach(operation: HostModelOperation): void {
    if (this.#disposed) { operation.dispose(); throw denied(); }
    this.#native = operation;
    operation.signal.addEventListener("abort", this.dispose, { once: true });
    if (operation.signal.aborted) this.dispose();
    this.assertCurrent();
  }
  ownsModels(models: HostModelOperation["models"]): boolean { return this.#native?.models === models; }
  markUse = (): Promise<void> => {
    if (!this.#marker) {
      this.#marker = Promise.resolve().then(async () => {
        this.checkAlive(); await this.input.beforeUse!(); this.checkAlive();
      });
      void this.#marker.catch(this.dispose);
    }
    return this.#marker;
  };
  private checkAlive(): void { if (this.#disposed || this.signal.aborted) throw denied(); }
  assertCurrent = (): void => {
    try {
      this.checkAlive(); this.#native?.assertCurrent();
      this.#publication?.view.signal.throwIfAborted();
      for (const capture of this.#captures.values()) capture.operation?.assertCurrent();
      for (const { guard } of this.#sources.values()) guard.assertCurrent();
    } catch { this.dispose(); throw denied(); }
  };
  assertReady = (): void => {
    this.assertCurrent();
    if (this.#openingSource) { this.dispose(); throw denied(); }
    for (const capture of this.#captures.values()) if (!capture.operation) { this.dispose(); throw denied(); }
  };
  assertFresh = async (): Promise<void> => {
    try {
      this.assertCurrent(); await this.#native?.assertFresh();
      for (const capture of this.#captures.values()) {
        await capture.opening; await capture.operation!.assertFresh(); this.assertCurrent();
      }
      for (const { guard } of this.#sources.values()) { await guard.assertFresh(); this.assertCurrent(); }
      this.assertReady();
    } catch { this.dispose(); throw denied(); }
  };
  async assertSafe(value: unknown): Promise<void> {
    try {
      this.assertCurrent();
      for (const capture of this.#captures.values()) {
        await capture.opening;
        if (capture.operation) await issuedPluginOperation(capture.operation)?.assertSafe(value);
        this.assertCurrent();
      }
    } catch { this.dispose(); throw denied(); }
  }
  retainSource(key: string, factory: (signal: AbortSignal) => NativeSourceGuard): RetainedSourceGuard {
    this.assertCurrent();
    const existing = this.#sources.get(key);
    if (existing) return existing.retained;
    if (this.#openingSource) { this.dispose(); throw denied(); }
    this.#openingSource = true;
    let guard: NativeSourceGuard | undefined;
    try {
      guard = factory(this.signal); this.checkAlive();
      if (guard.signal.aborted) throw denied();
      const pinned = guard;
      const assertPinned = () => {
        try { this.checkAlive(); this.#native?.assertCurrent(); pinned.assertCurrent(); }
        catch { this.dispose(); throw denied(); }
      };
      const retained = Object.freeze({ signal: this.signal, assertCurrent: assertPinned,
        assertFresh: async () => {
          try { assertPinned(); await pinned.assertFresh(); assertPinned(); }
          catch { this.dispose(); throw denied(); }
        },
      });
      this.#sources.set(key, { guard, retained });
      guard.signal.addEventListener("abort", this.dispose, { once: true });
      this.assertCurrent(); return retained;
    } catch {
      if (guard && !this.#sources.has(key)) { try { guard.dispose(); } catch { /* Shutdown cannot throw. */ } }
      this.dispose(); throw denied();
    } finally { this.#openingSource = false; }
  }
  openPublicationSources(): NativePrivatePublication {
    this.assertCurrent();
    if (this.#publication) return this.#publication.view;
    if (this.#captures.size) { this.dispose(); throw denied(); }
    this.#publication = new PrivatePublicationCollector(); return this.#publication.view;
  }
  acquire(key: string, factory: PrivateOperationFactory): Promise<RetainedPrivateOperation> {
    try { this.assertCurrent(); } catch { return Promise.reject(denied()); }
    const existing = this.#captures.get(key);
    if (existing) return existing.opening.then(operation => { this.assertCurrent(); return operation; });
    if (this.#captures.size >= 64) { this.dispose(); return Promise.reject(denied()); }
    const publication = this.#publication;
    try { publication?.begin(); } catch { this.dispose(); return Promise.reject(denied()); }
    let marked = false;
    let resolve!: (operation: RetainedPrivateOperation) => void;
    let reject!: (error: Error) => void;
    const opening = new Promise<RetainedPrivateOperation>((yes, no) => { resolve = yes; reject = no; });
    const capture: Capture = { opening, reject }; this.#captures.set(key, capture);
    try {
      const pending = factory({ signal: this.signal, ...(publication ? { publication: true as const } : {}), beforeUse: async () => {
        await this.markUse(); this.assertCurrent(); marked = true;
      } });
      void Promise.resolve(pending).then(operation => {
        capture.operation = operation;
        if (!marked || this.#disposed) { operation.dispose(); throw denied(); }
        operation.signal.addEventListener("abort", this.dispose, { once: true });
        if (operation.signal.aborted) throw denied();
        this.assertCurrent();
        // Only actual model/MCP slots or the real plugin owner issuer's SAME operation
        // can supply a source. A shaped operation still fails before fetch is exposed.
        if (publication) publication.accept(takeNativePrivateSourceProof(operation));
        const plugin = issuedPluginOperation(operation);
        resolve(Object.freeze({ fetch: operation.fetch, signal: operation.signal,
          assertCurrent: () => { this.assertCurrent(); operation.assertCurrent(); },
          assertFresh: async () => { this.assertCurrent(); await operation.assertFresh(); this.assertCurrent(); },
          ...(plugin ? {
            withSecret: async <T>(run: (value: string) => T | Promise<T>): Promise<T> => {
              this.assertCurrent(); const result = await plugin.withSecret(run);
              await plugin.assertSafe(result); this.assertCurrent(); return result;
            },
            assertSafe: async (value: unknown) => { this.assertCurrent(); await plugin.assertSafe(value); this.assertCurrent(); },
          } : {}),
        }));
      }).catch(() => { this.dispose(); reject(denied()); });
    } catch { this.dispose(); reject(denied()); }
    void capture.opening.catch(() => undefined); return capture.opening;
  }
  dispose = (): void => {
    if (this.#disposed) return;
    this.#disposed = true;
    this.signal.removeEventListener("abort", this.dispose);
    this.#native?.signal.removeEventListener("abort", this.dispose);
    this.#controller.abort();
    for (const capture of this.#captures.values()) {
      capture.reject(denied()); capture.operation?.signal.removeEventListener("abort", this.dispose);
      try { capture.operation?.dispose(); } catch { /* Shutdown cannot throw. */ }
    }
    try { this.#native?.dispose(); } catch { /* Shutdown cannot throw. */ }
    for (const { guard } of this.#sources.values()) {
      guard.signal.removeEventListener("abort", this.dispose);
      try { guard.dispose(); } catch { /* Shutdown cannot throw. */ }
    }
    this.#sources.clear(); this.#captures.clear(); this.#native = undefined;
    this.#publication?.seal(); this.#publication = undefined; this.retired();
  };
}
