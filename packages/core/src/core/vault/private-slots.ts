import { createHash } from "node:crypto";

import {
  canonicalPrivateCredentialEndpoint, privateCredentialSelectionUpdateSchema, privateCredentialSlotIdSchema,
  type PrivateCredentialReferencesSnapshot, type PrivateCredentialSelectionUpdate,
  type PrivateCredentialSlotState, type PrivateCredentialTarget,
} from "@promi/protocol";

import type { ProductConfigStore } from "../config/store.js";
import { NativePluginManager } from "../system/plugins/manager.js";
import type { NativePluginSource } from "../system/plugins/contract.js";
import type { PrivateSourceProof } from "./private-publication-proof.js";
import type { CredentialVault, VaultBoundUse } from "./store.js";
import { VaultStreamingHttp } from "./streaming-http.js";

const compiledSource = () => undefined;
const publicationProofs = new WeakMap<PrivateSlotOperation, PrivateSourceProof>();
/** Host-only one-shot transfer. Shape, callbacks and task IDs cannot register an operation. */
export function takePrivateSlotSourceProof(operation: PrivateSlotOperation): PrivateSourceProof {
  const proof = publicationProofs.get(operation);
  if (!proof) throw new Error("Original private source proof missing");
  publicationProofs.delete(operation);
  return proof;
}
type PluginPublicationSource = Readonly<{ owner: NativePluginManager; source: NativePluginSource }>;

export interface PrivateSlotDefinition {
  slot: string;
  title: string;
  /** Authenticated host-derived native implementation or canonical MCP source identity. */
  source: string;
  keyHints?: readonly string[];
  targets: readonly {
    endpoint: string; header: string; prefix: string; methods: readonly ("GET" | "POST" | "DELETE")[];
    /** Exact query strings (each starting with "?") this destination may be called with, instead of none. */
    queries?: readonly string[];
  }[];
  supported: boolean;
}
export interface PrivateSlotScope {
  /** Host requests a proof from THIS real capture; not permission to capture or dispatch. */
  publication?: true;
  signal?: AbortSignal;
  /** Host-only source/registration fence, never supplied by a wire caller. */
  assertCurrent?: () => void;
  /** Host-private durable first-use barrier, after source pinning and before capture. */
  beforeUse?: () => Promise<void>;
}
export interface PrivateSlotOperation {
  fetch: typeof fetch;
  signal: AbortSignal;
  assertCurrent(): void;
  assertFresh(): Promise<void>;
  dispose(): void;
}
interface RecordEntry {
  definition: PrivateSlotDefinition;
  context: string;
  prefix: string;
  targets: PrivateCredentialTarget[];
  /** Host-only: a target's allowed exact queries, by consumer. */
  queries: ReadonlyMap<string, readonly string[]>;
  assertSource: () => void;
  assertSelectionSource: () => void;
  publicationSource?: PluginPublicationSource;
  readonly incarnation: object;
}

function digest(value: unknown): string { return createHash("sha256").update(JSON.stringify(value)).digest("hex"); }
function unavailable(): Error { return new Error("Private credential unavailable. Review the Vault selection and its approved destination."); }
function stale(): Error { return new Error("Private credential context changed. Review the latest selection and destination."); }
const forbiddenHeaders = new Set(["proxy-authorization", "cookie", "set-cookie", "host", "connection", "content-length", "content-type", "transfer-encoding", "keep-alive", "proxy-connection", "te", "trailer", "upgrade"]);

/** Profile-owned model/MCP slots, not a general resolver or a plugin/model API. */
export class PrivateCredentialSlots {
  private vault: CredentialVault | undefined;
  private readonly definitions = new Map<string, RecordEntry>();
  private readonly states = new Map<string, PrivateCredentialSlotState>();
  private readonly active = new Set<AbortController>();
  private readonly listeners = new Set<() => void>();
  private readonly unsubscribe: () => void;
  private signature = "";
  private epoch = 0;
  private admission = new AbortController();
  private readonly sourceAdmissions = new Map<string, { revision: number; stamp: string; controller: AbortController }>();
  private closed = false;

  constructor(private readonly config: ProductConfigStore, private readonly http = new VaultStreamingHttp()) {
    this.readConfig();
    this.unsubscribe = config.subscribe(() => { this.readConfig(); void this.refresh(); });
  }
  attach(vault: CredentialVault): void {
    if (this.vault && this.vault !== vault) throw unavailable();
    this.vault = vault;
    void this.refresh();
  }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  private publish(): void { for (const listener of this.listeners) { try { listener(); } catch { /* Metadata listeners cannot export errors. */ } } }
  /** Revoke physical legacy/native work before any new admission is published. */
  private retireAdmission(): void {
    const previous = this.admission;
    this.admission = new AbortController();
    previous.abort();
    for (const controller of this.active) controller.abort();
  }
  private admissionStamp(slot: string, snapshot: PrivateCredentialReferencesSnapshot | undefined): string {
    if (!snapshot) return "unavailable";
    // Unbound unrelated providers keep their original lifetime. Selected private work is
    // deliberately conservative across private configuration/grant changes.
    return Object.hasOwn(snapshot.references, slot) ? JSON.stringify(["selected", snapshot.revision, snapshot.references[slot]]) : "legacy";
  }
  private sourceAdmission(slot: string, snapshot: PrivateCredentialReferencesSnapshot | undefined) {
    const stamp = this.admissionStamp(slot, snapshot);
    let state = this.sourceAdmissions.get(slot);
    if (!state) {
      state = { revision: 0, stamp, controller: new AbortController() };
      this.sourceAdmissions.set(slot, state);
    } else if (state.stamp !== stamp) this.retireSourceAdmission(state, stamp);
    return state;
  }
  private retireSourceAdmission(state: { revision: number; stamp: string; controller: AbortController }, stamp = state.stamp): void {
    const previous = state.controller;
    state.controller = new AbortController(); state.stamp = stamp; state.revision++;
    previous.abort();
  }
  private readConfig(): PrivateCredentialReferencesSnapshot | undefined {
    let snapshot: PrivateCredentialReferencesSnapshot | undefined;
    try { snapshot = this.config.privateCredentialSelections(); } catch { /* Unavailable is a selected denial, never legacy fallback. */ }
    const signature = snapshot ? JSON.stringify(snapshot) : "unavailable";
    if (signature !== this.signature) {
      this.signature = signature; this.epoch++;
      this.states.clear();
      this.retireAdmission();
      for (const [slot] of this.sourceAdmissions) this.sourceAdmission(slot, snapshot);
      this.publish();
    }
    return snapshot;
  }
  /** Monotonic admission fence, including selection A→B→A and unreadable/repaired config. */
  revision(slot?: string): number {
    const snapshot = this.readConfig();
    return slot === undefined ? this.epoch : this.sourceAdmission(slot, snapshot).revision;
  }
  /** Host-only lifetime for the same monotonic revision, including unbound legacy work. */
  signal(slot?: string): AbortSignal {
    if (this.closed) throw unavailable();
    const snapshot = this.readConfig();
    return slot === undefined ? this.admission.signal : this.sourceAdmission(slot, snapshot).controller.signal;
  }
  selected(slot: string): boolean {
    const config = this.readConfig();
    return config === undefined || Object.hasOwn(config.references, slot);
  }
  define(input: PrivateSlotDefinition, assertSource: () => void = compiledSource, assertSelectionSource = assertSource, publicationSource?: PluginPublicationSource): void {
    if (publicationSource && (!(publicationSource.owner instanceof NativePluginManager)
      || publicationSource.source.identity !== input.source)) throw unavailable();
    if (this.closed || !privateCredentialSlotIdSchema.safeParse(input.slot).success
      || !input.source || input.source.length > 2000 || /[\u0000-\u001f\u007f]/u.test(input.source)
      || !input.title || input.title.length > 300 || input.targets.length > 100) throw unavailable();
    const targets = input.targets.map(target => {
      const endpoint = canonicalPrivateCredentialEndpoint(target.endpoint);
      const header = target.header.toLowerCase();
      if (!endpoint || endpoint !== target.endpoint || !/^[!#$%&'*+.^_`|~0-9a-z-]+$/u.test(header)
        || header.length > 120 || forbiddenHeaders.has(header) || !/^[\u0020-\u007e]{0,200}$/u.test(target.prefix)
        || target.methods.length === 0 || target.methods.length > 3
        || target.methods.some(method => !["GET", "POST", "DELETE"].includes(method))
        || new Set(target.methods).size !== target.methods.length) throw unavailable();
      const queries = [...(target.queries ?? [])].sort();
      if (queries.length > 100 || new Set(queries).size !== queries.length || queries.some(query => !/^\?[A-Za-z0-9._~=&-]{1,300}$/u.test(query))) throw unavailable();
      return { endpoint, header, prefix: target.prefix, methods: [...target.methods].sort(), ...(queries.length ? { queries } : {}) };
    }).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    const dispatches = targets.flatMap(target => target.methods.map(method => `${method} ${target.endpoint}`));
    if (new Set(dispatches).size !== dispatches.length || (input.supported && targets.length === 0)) throw unavailable();
    const definition: PrivateSlotDefinition = { ...input, keyHints: [...(input.keyHints ?? ["*"])], targets };
    const context = digest(["promi-private-slot-v1", input.slot, input.source, input.supported, targets]);
    const previous = this.definitions.get(input.slot);
    if (assertSource !== compiledSource && previous?.context === context && previous.assertSource === assertSource && previous.assertSelectionSource === assertSelectionSource
      && previous.publicationSource?.owner === publicationSource?.owner && previous.publicationSource?.source === publicationSource?.source) return;
    const prefix = `host:${digest(input.slot)}:`;
    const record: RecordEntry = { definition, context, prefix, assertSource, assertSelectionSource, incarnation: Object.freeze({}),
      ...(publicationSource ? { publicationSource: Object.freeze({ owner: publicationSource.owner, source: publicationSource.source }) } : {}),
      targets: targets.map(target => { const { queries: _queries, ...shown } = target; return { ...shown, consumer: prefix + digest([context, target]) }; }),
      queries: new Map(targets.flatMap(target => target.queries ? [[prefix + digest([context, target]), target.queries] as const] : [])) };
    this.definitions.set(input.slot, record);
    this.states.delete(input.slot);
    // A new authenticated definition cannot revive a prior operation, even if its bytes return.
    this.epoch++;
    this.retireAdmission();
    const admission = this.sourceAdmissions.get(input.slot);
    if (admission) this.retireSourceAdmission(admission);
    this.publish();
    void this.refresh();
  }
  private base(record: RecordEntry): PrivateCredentialSlotState {
    const config = this.readConfig();
    const reference = config?.references[record.definition.slot];
    return {
      slot: record.definition.slot, context: record.context, title: record.definition.title, source: record.definition.source,
      ...(reference ? { reference } : {}), configRevision: config?.revision ?? null,
      status: !config ? "unavailable" : !record.definition.supported ? "unsupported" : reference ? "unavailable" : "unselected",
      keyHints: [...(record.definition.keyHints ?? ["*"])], targets: structuredClone(record.targets),
    };
  }
  cached(slot: string): PrivateCredentialSlotState | undefined {
    this.readConfig();
    const record = this.definitions.get(slot);
    const state = this.states.get(slot);
    return record ? structuredClone(state ?? this.base(record)) : undefined;
  }
  async metadata(slot: string): Promise<PrivateCredentialSlotState> {
    const record = this.definitions.get(slot);
    if (!record) throw unavailable();
    const epoch = this.revision();
    const result = this.base(record);
    try {
      record.assertSource();
      if (result.reference && result.status !== "unsupported" && result.configRevision !== null && this.vault) {
        result.status = "ready";
        for (const target of record.targets) {
          const status = await this.vault.checkBinding(target.consumer, result.reference);
          if (status !== "ready") { result.status = status; break; }
        }
      }
      record.assertSource();
    } catch { result.status = "unavailable"; }
    if (this.closed || this.definitions.get(slot) !== record || this.revision() !== epoch) throw stale();
    this.states.set(slot, structuredClone(result));
    return result;
  }
  async refresh(): Promise<void> {
    if (this.closed) return;
    await Promise.allSettled([...this.definitions.keys()].map(slot => this.metadata(slot)));
    if (!this.closed) this.publish();
  }
  async list(): Promise<PrivateCredentialSlotState[]> {
    return Promise.all([...this.definitions.keys()].sort().map(slot => this.metadata(slot)));
  }
  async select(slot: string, input: PrivateCredentialSelectionUpdate, scope: PrivateSlotScope = {}): Promise<PrivateCredentialSlotState> {
    const parsed = privateCredentialSelectionUpdateSchema.safeParse(input);
    if (!parsed.success) throw unavailable();
    const update = parsed.data;
    // Only the MCP owner's serialized native transition may consume a recovery request.
    if (update.recoverBlocked) throw unavailable();
    const record = this.definitions.get(slot);
    const config = this.readConfig();
    if (!record || !config || !this.vault || record.context !== update.context || config.revision !== update.expectedConfigRevision) throw stale();
    const epoch = this.revision();
    const assertCurrent = () => {
      scope.signal?.throwIfAborted(); scope.assertCurrent?.(); record.assertSelectionSource();
      if (this.closed || this.definitions.get(slot) !== record || this.revision() !== epoch) throw stale();
    };
    assertCurrent();
    if (update.action === "select") {
      if (!record.definition.supported) throw unavailable();
      const contexts = (targets: readonly { consumer: string; endpoint: string }[]) => targets.map(target => [target.consumer, target.endpoint]).sort();
      if (JSON.stringify(contexts(update.targets)) !== JSON.stringify(contexts(record.targets))) throw stale();
      await this.vault.bindAll(record.prefix, record.targets.map(target => ({ consumer: target.consumer, label: `${record.definition.title} · ${target.endpoint}` })),
        update.selection.reference, update.selection.revision, { expectedEntryId: update.selection.entryId, signal: scope.signal, assertCurrent });
      assertCurrent();
      this.config.setPrivateCredentialSelection(slot, update.selection.reference, config.revision);
    } else {
      const vault = await this.vault.status();
      assertCurrent();
      if (vault.state === "locked") throw unavailable();
      if (vault.state === "unlocked") await this.vault.unbind(record.prefix, vault.revision, { signal: scope.signal });
      assertCurrent();
      this.config.setPrivateCredentialSelection(slot, undefined, config.revision);
    }
    return this.metadata(slot);
  }
  /** One captured logical operation. Never pass the authority or value closure to an adapter. */
  async open(slot: string, scope: PrivateSlotScope = {}): Promise<PrivateSlotOperation> {
    const record = this.definitions.get(slot), config = this.readConfig(), vault = this.vault;
    const reference = config?.references[slot];
    if (!record?.definition.supported || !config || !reference || !vault || this.closed) throw unavailable();
    const epoch = this.revision(), source = record.assertSource;
    const beforeUse = scope.beforeUse;
    // An arbitrary existing callback/MCP source cannot manufacture an independent proof.
    // Until a concrete source owner is wired, required publication is denied BEFORE use/HTTP.
    if (scope.publication && source !== compiledSource && !record.publicationSource) throw unavailable();
    const originalSources: PrivateSourceProof[] = [];
    if (scope.publication && record.publicationSource) {
      originalSources.push(record.publicationSource.owner.captureSource(record.publicationSource.source));
    }
    const controller = new AbortController();
    const signal = scope.signal ? AbortSignal.any([controller.signal, scope.signal]) : controller.signal;
    let use: VaultBoundUse | undefined;
    let disposed = false;
    let result: PrivateSlotOperation | undefined;
    let sourceProof: PrivateSourceProof | undefined;
    const dispose = () => {
      if (disposed) return;
      disposed = true; this.active.delete(controller);
      signal.removeEventListener("abort", dispose); use?.dispose(); controller.abort();
      sourceProof?.signal.removeEventListener("abort", dispose);
      // Once taken by the authenticated owner, normal I/O disposal MUST NOT revoke source.
      if (!result || publicationProofs.has(result)) {
        if (result) publicationProofs.delete(result);
        sourceProof?.dispose();
        for (const proof of originalSources) proof.dispose();
      }
    };
    this.active.add(controller);
    signal.addEventListener("abort", dispose, { once: true });
    const assertCurrent = () => {
      if (disposed || this.closed) throw unavailable();
      signal.throwIfAborted(); scope.assertCurrent?.(); source();
      if (this.definitions.get(slot) !== record || this.revision() !== epoch) throw stale();
      use?.assertCurrent();
      sourceProof?.assertCurrent();
    };
    try {
      assertCurrent();
      if (beforeUse !== undefined) {
        if (typeof beforeUse !== "function") throw unavailable();
        await beforeUse();
        assertCurrent(); // Original record/config/Vault/source, never renewed after the wait.
      }
      use = await vault.acquireBoundUse(record.targets[0]!.consumer, reference, { signal });
      if (disposed) { use.dispose(); throw unavailable(); }
      use.signal.addEventListener("abort", dispose, { once: true });
      assertCurrent();
      if (scope.publication) {
        originalSources.push(use.borrowSourceProof());
        // Pin every declared consumer from actual authorized captures, never metadata readiness.
        for (const target of record.targets.slice(1)) {
          const additional = await vault.acquireBoundUse(target.consumer, reference, { signal });
          try { assertCurrent(); originalSources.push(additional.borrowSourceProof()); }
          finally { additional.dispose(); }
        }
        sourceProof = this.makeSourceProof(slot, record.incarnation, epoch, originalSources);
        sourceProof.assertCurrent();
        sourceProof.signal.addEventListener("abort", dispose, { once: true });
      }
      const fetchers = new Map<string, typeof fetch>();
      for (const target of record.targets) for (const method of target.methods) {
        const queries = record.queries.get(target.consumer);
        // A target with queries is only ever called with one of them, never bare.
        for (const query of queries ?? [undefined]) fetchers.set(`${method} ${target.endpoint}${query ?? ""}`, this.http.createFetch(vault, {
          ...target, method, reference, signal, assertCurrent, lifetimeMs: 300_000, ...(query ? { query } : {}),
        }));
      }
      const fetch: typeof globalThis.fetch = async (input, init) => {
        assertCurrent();
        const url = input instanceof Request ? input.url : new URL(String(input)).href;
        const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
        const send = fetchers.get(`${method} ${url}`);
        if (!send) throw unavailable();
        return send(input, init);
      };
      result = { fetch, signal, assertCurrent, assertFresh: async () => { assertCurrent(); await use!.assertFresh(); assertCurrent(); }, dispose };
      if (sourceProof) publicationProofs.set(result, sourceProof);
      return result;
    } catch { dispose(); throw unavailable(); }
  }
  /** Separate environment: no scope, original use, fetchers, task owner or secret. */
  private makeSourceProof(slot: string, incarnation: object, epoch: number, originals: readonly PrivateSourceProof[]): PrivateSourceProof {
    const proofs = [...originals];
    const controller = new AbortController();
    const admission = this.admission.signal;
    const dispose = () => {
      if (controller.signal.aborted) return;
      controller.abort(); admission.removeEventListener("abort", dispose);
      for (const proof of proofs) { proof.signal.removeEventListener("abort", dispose); proof.dispose(); }
      proofs.length = 0;
    };
    const assertCurrent = () => {
      try {
        if (controller.signal.aborted || this.closed || this.definitions.get(slot)?.incarnation !== incarnation || this.revision() !== epoch) throw stale();
        admission.throwIfAborted();
        for (const proof of proofs) proof.assertCurrent();
      } catch { dispose(); throw unavailable(); }
    };
    admission.addEventListener("abort", dispose, { once: true });
    for (const proof of proofs) proof.signal.addEventListener("abort", dispose, { once: true });
    assertCurrent();
    return Object.freeze({ signal: controller.signal, assertCurrent, dispose, assertFresh: async () => {
      try { assertCurrent(); for (const proof of proofs) { await proof.assertFresh(); assertCurrent(); } }
      catch { dispose(); throw unavailable(); }
    } });
  }
  close(): void {
    this.closed = true; this.unsubscribe(); this.admission.abort();
    for (const state of this.sourceAdmissions.values()) state.controller.abort();
    this.sourceAdmissions.clear();
    for (const controller of this.active) controller.abort();
    this.active.clear(); this.definitions.clear(); this.states.clear(); this.listeners.clear();
  }
}
