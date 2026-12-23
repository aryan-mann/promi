import { isDeepStrictEqual } from "node:util";
import { openaiProvider, anthropicProvider, openrouterProvider, mistralProvider, typesafeProvider,
  type AnyModel, type Provider } from "@promi/runtime/models";

// Intended location: packages/core/src/vault/native-model-auth.ts. Resolve pi-ai
// through @promi/runtime's 1.5.2 installation, NOT core's existing 1.4 dependency.
import type { ProductConfigStore } from "../config/store.js";
import { PrivateCredentialSlots, type PrivateSlotOperation } from "../vault/private-slots.js";

interface Plan {
  id: string; api: string; baseUrl: string; endpoint: string;
  operation: "chat" | "classifier"; header?: string; prefix?: string;
}
const plans: readonly Plan[] = [
  { id: "openai", api: "openai-responses", baseUrl: "https://api.openai.com/v1", endpoint: "https://api.openai.com/v1/responses", operation: "chat" },
  { id: "anthropic", api: "anthropic-messages", baseUrl: "https://api.anthropic.com", endpoint: "https://api.anthropic.com/v1/messages?beta=true", operation: "chat", header: "x-api-key", prefix: "" },
  { id: "openrouter", api: "openai-completions", baseUrl: "https://openrouter.ai/api/v1", endpoint: "https://openrouter.ai/api/v1/chat/completions", operation: "chat" },
  { id: "openrouter", api: "anthropic-messages", baseUrl: "https://openrouter.ai/api", endpoint: "https://openrouter.ai/api/v1/messages?beta=true", operation: "chat" },
  { id: "mistral", api: "mistral-conversations", baseUrl: "https://api.mistral.ai", endpoint: "https://api.mistral.ai/v1/chat/completions", operation: "chat" },
  { id: "typesafe", api: "typesafe-system-one", baseUrl: "https://api.typesafe.ai/v1/", endpoint: "https://api.typesafe.ai/v1/systemone", operation: "classifier" },
];
export class NativeModelPolicyError extends Error {
  constructor() { super("Host model operation unavailable or revoked"); this.name = "NativeModelPolicyError"; }
}
const denied = () => new NativeModelPolicyError();
export interface NativeAdmission {
  readonly mode: "legacy" | "host-transport";
  readonly signal: AbortSignal;
  assertCurrent(): void;
  dispose(): void;
}

/** Host-private scope, never serialized, put in a transcript, or exposed by Models getters. */
export interface NativeModelOperation {
  readonly mode: "legacy" | "host-transport";
  readonly signal: AbortSignal;
  assertCurrent(): void;
  assertFresh(): Promise<void>;
  /** Only usable in host mode; delegates exclusively to bounded Vault I/O. */
  fetch: typeof globalThis.fetch;
  dispose(): void;
}

/**
 * Host authority underneath native-models.ts, using private 1.5 native factories.
 * No native identity is accepted from callers or public provider registration.
 *
 * The owner must route all registration/replacement/deletion through invalidate()
 * and never admit an extension factory as native. No caller supplies native identity.
 */
export class NativeModelAuth {
  readonly slots: PrivateCredentialSlots;
  private readonly natives: ReadonlyMap<string, Provider>;
  private readonly catalogs = new Map<string, readonly AnyModel[]>();
  private readonly replaced = new Set<string>();
  private readonly active = new Map<string, Set<AbortController>>();
  private readonly credentialEpochs = new Map<string, { revision: number; controller: AbortController }>();
  private closed = false;

  constructor(config: ProductConfigStore, slots = new PrivateCredentialSlots(config),
    private readonly sources: { checkLegacySources?: (id: string) => void } = {}) {
    this.slots = slots;
    const natives: readonly Provider[] = [openaiProvider(), anthropicProvider(), openrouterProvider(), mistralProvider(), typesafeProvider()];
    this.natives = new Map<string, Provider>(natives.map(provider => [provider.id, provider]));
    // Catalogue data can be shared by factory instances. Never use caller-mutable
    // native catalogue objects themselves as the authority comparison baseline.
    for (const [id, provider] of this.natives) this.catalogs.set(id, structuredClone(provider.getAllModels?.() ?? provider.getModels()));
    for (const id of new Set(plans.map(plan => plan.id))) {
      const routes = plans.filter(plan => plan.id === id);
      slots.define({
        slot: this.slot(id), title: `${id} API key`, supported: true,
        // Deliberately a NEW source. Old 1.4 approvals do not transfer silently.
        source: `pi-ai@1.5.2/native/${id}/${routes.map(plan => plan.api).sort().join("+")}/host-v1`,
        keyHints: [`${id}.api_key`, `${id}.key`, id],
        targets: routes.map(plan => ({ endpoint: plan.endpoint, header: plan.header ?? "authorization", prefix: plan.prefix ?? "Bearer ", methods: ["POST"] })),
      }, () => this.assertSource(id));
    }
  }
  slot(id: string): string { return `model:${id}`; }
  /** Synchronous passive file/source fence; never resolve commands or consult a selected Vault slot. */
  private checkLegacySources(id: string): void {
    try { this.sources.checkLegacySources?.(id); } catch { throw denied(); }
  }
  private assertSource(id: string): void {
    if (this.closed || this.replaced.has(id) || !this.natives.has(id)) throw denied();
  }
  /** Permanent loss of native authority in this host, including replace→restore. */
  invalidate(id: string): void {
    this.replaced.add(id);
    for (const owner of this.active.get(id) ?? []) owner.abort();
  }
  private credentialEpoch(id: string) {
    let epoch = this.credentialEpochs.get(id);
    if (!epoch) {
      epoch = { revision: 0, controller: new AbortController() };
      this.credentialEpochs.set(id, epoch);
    }
    return epoch;
  }
  /** Explicit legacy account/key change, NOT native-source replacement or OAuth rotation. */
  credentialChanged(id: string): void {
    if (this.closed) throw denied();
    const previous = this.credentialEpoch(id);
    this.credentialEpochs.set(id, { revision: previous.revision + 1, controller: new AbortController() });
    previous.controller.abort();
  }
  selected(id: string): boolean { return this.slots.selected(this.slot(id)); }
  status(id: string): boolean {
    this.assertSource(id);
    return this.slots.cached(this.slot(id))?.status === "ready";
  }
  catalog(id: string): readonly AnyModel[] {
    this.assertSource(id);
    return structuredClone((this.catalogs.get(id) ?? []).filter(model => plans.some(plan => plan.id === id && plan.api === model.api && plan.baseUrl === model.baseUrl && plan.operation === (model.type ?? "chat"))));
  }
  /** Host-private dispatch; the facade never exports this provider. */
  provider(model: AnyModel): Provider { this.assertModel(model); return this.natives.get(model.provider)!; }
  assertModel(model: AnyModel): void {
    this.assertSource(model.provider);
    const canonical = this.catalogs.get(model.provider)?.find(entry => entry.id === model.id && (entry.type ?? "chat") === (model.type ?? "chat"));
    if (!canonical || !isDeepStrictEqual(canonical, model)
      || !plans.some(plan => plan.id === model.provider && plan.api === model.api && plan.baseUrl === model.baseUrl && plan.operation === (model.type ?? "chat"))) throw denied();
  }

  /**
   * Capture BEFORE async auth/hooks/routing. Caller retains through all retries,
   * auxiliary inference and final publication, not merely one completeSimple().
   * Never persist or recover this authority: an interrupted operation must fail.
   */
  async capture(model: AnyModel, options: { signal?: AbortSignal; lifetimeMs?: number } = {}): Promise<NativeModelOperation> {
    const lifetimeMs = options.lifetimeMs ?? 300_000;
    if (!Number.isSafeInteger(lifetimeMs) || lifetimeMs < 1 || lifetimeMs > 300_000) throw denied();
    if (this.selected(model.provider)) this.assertModel(model);
    // Pin the physical model independently of subsequent caller mutation.
    const pinned = structuredClone(model);
    const id = pinned.provider, slot = this.slot(id);
    const revision = this.slots.revision(slot), selection = this.slots.signal(slot);
    const mode = this.slots.selected(slot) ? "host-transport" : "legacy";
    if (mode === "legacy") this.checkLegacySources(id);
    const credential = mode === "legacy" ? this.credentialEpoch(id) : undefined;
    const owner = new AbortController();
    const signal = AbortSignal.any([owner.signal, selection, ...(credential ? [credential.controller.signal] : []), ...(options.signal ? [options.signal] : [])]);
    const owners = this.active.get(id) ?? new Set<AbortController>();
    owners.add(owner); this.active.set(id, owners);
    let use: PrivateSlotOperation | undefined;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      if (timer) clearTimeout(timer);
      signal.removeEventListener("abort", dispose);
      use?.signal.removeEventListener("abort", dispose);
      owners.delete(owner);
      if (!owners.size && this.active.get(id) === owners) this.active.delete(id);
      try { use?.dispose(); } finally { owner.abort(); }
    };
    const assertAdmission = () => {
      if (!this.closed && credential) this.checkLegacySources(id);
      if (disposed || signal.aborted || selection !== this.slots.signal(slot)
        || revision !== this.slots.revision(slot)
        || (this.slots.selected(slot) ? "host-transport" : "legacy") !== mode
        || (credential && this.credentialEpochs.get(id) !== credential)) throw denied();
      if (mode === "host-transport") this.assertModel(pinned);
      if (this.closed) throw denied();
    };
    const assertCurrent = () => {
      try { assertAdmission(); use?.assertCurrent(); } catch { throw denied(); }
    };
    signal.addEventListener("abort", dispose, { once: true });
    timer = setTimeout(dispose, lifetimeMs); timer.unref();
    try {
      assertCurrent();
      if (mode === "host-transport") {
        const opened = await this.slots.open(slot, { signal, assertCurrent: assertAdmission });
        if (disposed) { opened.dispose(); throw denied(); }
        use = opened;
        use.signal.addEventListener("abort", dispose, { once: true });
        if (use.signal.aborted) { dispose(); throw denied(); }
      }
      assertCurrent();
      const assertFresh = async () => {
        assertCurrent();
        try { await use?.assertFresh(); } catch { throw denied(); }
        assertCurrent();
      };
      await assertFresh();
      return Object.freeze({ mode, signal, assertCurrent, assertFresh, dispose,
        fetch: async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
          await assertFresh();
          if (!use) throw denied(); // NEVER an anonymous/legacy network fallback.
          try {
            const response = await use.fetch(input, { ...init, signal: AbortSignal.any([signal, ...(init?.signal ? [init.signal] : []), ...(input instanceof Request && init?.signal === undefined ? [input.signal] : [])]) });
            try { await assertFresh(); return response; }
            catch { void response.body?.cancel().catch(() => undefined); throw denied(); }
          } catch { throw denied(); }
        },
      });
    } catch { dispose(); throw denied(); }
  }
  /** Metadata/auth admission for ANY provider; no Vault acquire and no unlock renewal. */
  admit(id: string): NativeAdmission {
    if (this.closed) throw denied();
    const slot = this.slot(id), revision = this.slots.revision(slot), selection = this.slots.signal(slot);
    const mode = this.selected(id) ? "host-transport" : "legacy";
    if (mode === "legacy") this.checkLegacySources(id);
    const credential = mode === "legacy" ? this.credentialEpoch(id) : undefined;
    const owner = new AbortController();
    const signal = AbortSignal.any([selection, owner.signal, ...(credential ? [credential.controller.signal] : [])]);
    const owners = this.active.get(id) ?? new Set<AbortController>();
    owners.add(owner); this.active.set(id, owners);
    let disposed = false;
    const dispose = () => {
      if (disposed) return;
      disposed = true; signal.removeEventListener("abort", dispose);
      owners.delete(owner);
      if (!owners.size && this.active.get(id) === owners) this.active.delete(id);
      owner.abort();
    };
    const assertCurrent = () => {
      if (!this.closed && credential) this.checkLegacySources(id);
      if (disposed || this.closed || signal.aborted || revision !== this.slots.revision(slot)
        || selection !== this.slots.signal(slot) || mode !== (this.selected(id) ? "host-transport" : "legacy")
        || (credential && this.credentialEpochs.get(id) !== credential)) throw denied();
    };
    signal.addEventListener("abort", dispose, { once: true });
    try { assertCurrent(); } catch { dispose(); throw denied(); }
    return { mode, signal, assertCurrent, dispose };
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const owners of this.active.values()) for (const owner of owners) owner.abort();
    this.active.clear();
    for (const epoch of this.credentialEpochs.values()) epoch.controller.abort();
    this.credentialEpochs.clear(); this.slots.close();
  }
}
