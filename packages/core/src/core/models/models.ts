import {
  AssistantMessageEventStream, InMemoryCredentialStore, builtinProviders, createModels, defaultProviderAuthContext, isModelType, normalizeContext, mergeClientIdentity,
  type AnyModel, type Api, type ApiStreamOptions, type AssistantImages, type AssistantMessage, type AuthCheck, type AuthOperationOptions,
  type AuthResult, type ClassifierResult, type CreateModelsOptions, type CredentialStore, type Model, type Models,
  type ModelsRequestTransforms, type StreamOptions, type Provider, type ProviderRequestOptions,
} from "@promi/runtime/models";
import { applyToolSchemaEnvelope } from "../vault/tool-schema-envelope.js";
import { applyToolUsage } from "./tool-usage.js";
import { NativeModelAuth, NativeModelPolicyError, type NativeAdmission, type NativeModelOperation } from "./auth.js";

const deny = () => new NativeModelPolicyError();
const combine = (...signals: (AbortSignal | null | undefined)[]) => AbortSignal.any(signals.filter((signal): signal is AbortSignal => signal !== undefined && signal !== null));
function cancellable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => { cleanup(); reject(deny()); };
    const cleanup = () => signal.removeEventListener("abort", abort);
    signal.addEventListener("abort", abort, { once: true });
    void work.then(value => { cleanup(); resolve(value); }, error => { cleanup(); reject(error); });
    if (signal.aborted) abort();
  });
}
interface Guard {
  readonly signal: AbortSignal;
  assertCurrent(): void;
  assertFresh(): Promise<void>;
}
function hook<A extends unknown[], R>(callback: ((...args: A) => R) | undefined, guard: Guard): ((...args: A) => Promise<Awaited<R>>) | undefined {
  if (!callback) return undefined;
  return async (...args: A): Promise<Awaited<R>> => {
    await guard.assertFresh();
    try { const result: Awaited<R> = await callback(...args); return result; }
    finally { await guard.assertFresh(); }
  };
}
function withSignal(guard: Guard, caller?: AbortSignal): Guard {
  const signal = combine(guard.signal, caller);
  return { signal,
    assertCurrent: () => { signal.throwIfAborted(); guard.assertCurrent(); },
    assertFresh: async () => { signal.throwIfAborted(); await guard.assertFresh(); signal.throwIfAborted(); },
  };
}
// Retain function/transport/signal identity, but detach caller-owned request data
// before any marker/auth await. No credential is added by this snapshot.
function pinnedOptions<T extends ProviderRequestOptions<never>>(input: T | undefined): T | undefined {
  if (!input) return undefined;
  return { ...input,
    headers: input.headers && structuredClone(input.headers),
    env: input.env && structuredClone(input.env),
    identity: input.identity && structuredClone(input.identity),
    ...("metadata" in input ? { metadata: structuredClone(input.metadata) } : {}),
    ...("nativeWeb" in input ? { nativeWeb: structuredClone(input.nativeWeb) } : {}),
    ...("samplingParams" in input ? { samplingParams: structuredClone(input.samplingParams) } : {}),
    ...("thinkingBudgets" in input ? { thinkingBudgets: structuredClone(input.thinkingBudgets) } : {}),
    ...("toolChoice" in input ? { toolChoice: structuredClone(input.toolChoice) } : {}),
    ...("deferred" in input ? { deferred: structuredClone(input.deferred) } : {}),
  };
}
function fenced<T extends ProviderRequestOptions<never>>(options: T, guard: Guard): T {
  return { ...options, signal: combine(guard.signal, options.signal),
    onPayload: hook(options.onPayload, guard), onResponse: hook(options.onResponse, guard),
  };
}
function assertOverrides(options: object | undefined): void {
  if (!options) return;
  for (const key of ["apiKey", "headers", "env", "fetch", "client", "authentication", "baseUrl", "baseURL", "authToken", "httpAgent", "dispatcher", "websocket"]) {
    if (key in options && Reflect.get(options, key) !== undefined) throw deny();
  }
  if ("transport" in options && options.transport !== undefined && options.transport !== "auto" && options.transport !== "sse") throw deny();
}
function assertDeferred(model: Model<Api>, handle: Parameters<Models["streamDeferred"]>[1]): void {
  if (handle.provider !== model.provider || handle.modelId !== model.id || handle.api !== model.api) throw deny();
}
function failure(model: Model<Api>, signal?: AbortSignal): AssistantMessage {
  return { role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: signal?.aborted ? "aborted" : "error", errorMessage: "Host model operation failed or was revoked", timestamp: Date.now() };
}

/** Outer owner: never release on inner done enqueue, only on final consumer acceptance. */
class FencedStream extends AssistantMessageEventStream {
  #guard: Guard | undefined;
  #accepted = false;
  #failed = false;
  readonly #model: Model<Api>;
  readonly #signal: AbortSignal | undefined;
  readonly #release: () => void;
  constructor(model: Model<Api>, signal: AbortSignal | undefined, release: () => void) {
    super(); this.#model = model; this.#signal = signal; this.#release = release;
  }
  readonly #onAbort = () => this.fail();
  attach(guard: Guard): void {
    if (this.#failed || this.#guard) throw deny();
    this.#guard = guard;
    guard.signal.addEventListener("abort", this.#onAbort, { once: true });
    if (guard.signal.aborted) this.fail();
  }
  #detach(): void { this.#guard?.signal.removeEventListener("abort", this.#onAbort); }
  fail(): void {
    if (this.#failed || this.#accepted) return;
    this.#failed = true; this.#detach(); this.#release();
    const error = failure(this.#model, this.#signal);
    super.push({ type: "error", reason: error.stopReason === "aborted" ? "aborted" : "error", error });
    super.end(error);
  }
  async #accept(): Promise<void> {
    if (this.#accepted) return;
    if (this.#failed) throw deny();
    await this.#guard?.assertFresh();
    if (this.#accepted) return;
    if (this.#failed) throw deny();
    this.#accepted = true; this.#detach(); this.#release();
  }
  override async result(): Promise<AssistantMessage> {
    const result = await super.result();
    try { await this.#accept(); return result; }
    catch { if (this.#accepted) return result; this.fail(); return failure(this.#model, this.#signal); }
  }
  override async *[Symbol.asyncIterator]() {
    const iterator = super[Symbol.asyncIterator]();
    try {
      for (;;) {
        const next = await iterator.next();
        if (next.done) break;
        const event = next.value;
        try {
          if (this.#failed) throw deny();
          if (!this.#accepted) await this.#guard?.assertFresh();
          if (event.type === "done" || event.type === "error") await this.#accept();
        } catch {
          if (this.#accepted) { yield event; continue; }
          this.fail();
          const error = failure(this.#model, this.#signal);
          yield { type: "error" as const, reason: error.stopReason === "aborted" ? "aborted" as const : "error" as const, error };
          return;
        }
        yield event;
      }
    } finally { await iterator.return?.(); if (!this.#accepted) this.fail(); }
  }
}

export interface HostModelOperation extends Guard {
  readonly models: Models;
  dispose(): void;
}
export interface BeginModelOperation {
  readonly model?: { readonly provider: string; readonly modelId: string };
  readonly signal?: AbortSignal;
  readonly lifetimeMs?: number;
  /** Durable host marker; complete BEFORE first physical model/auth use. */
  readonly beforeUse?: () => Promise<void>;
}
interface Captured {
  admission: NativeAdmission;
  opening?: Promise<NativeModelOperation>;
  scope?: NativeModelOperation;
}

function freezeData<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freezeData(child);
  }
  return value;
}
interface CatalogueSnapshot {
  readonly all: readonly AnyModel[];
  readonly chat: readonly Model<Api>[];
}
const emptyCatalogue: CatalogueSnapshot = { all: Object.freeze([]), chat: Object.freeze([]) };
function freezeCatalogue(source: readonly AnyModel[]): CatalogueSnapshot {
  if (!source.length) return emptyCatalogue;
  const all = freezeData(structuredClone(source));
  return { all, chat: Object.freeze(all.filter(model => isModelType(model, "chat"))) };
}

/** One logical task, not one HTTP attempt. No authority is reacquired after a denial. */
class Operation implements HostModelOperation {
  readonly models: Models;
  readonly signal: AbortSignal;
  private readonly owner = new AbortController();
  private readonly captures = new Map<string, Captured>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly lifetime: number;
  private disposed = false;
  private readonly beforeUse: (() => Promise<void>) | undefined;
  private firstUse: Promise<void> | undefined;
  constructor(private readonly host: NativeModels, input: BeginModelOperation) {
    const lifetime = input.lifetimeMs ?? 300_000;
    if (!Number.isSafeInteger(lifetime) || lifetime < 1 || lifetime > 300_000
      || (input.beforeUse !== undefined && typeof input.beforeUse !== "function")) throw deny();
    this.lifetime = lifetime;
    this.signal = combine(this.owner.signal, input.signal);
    this.beforeUse = input.beforeUse;
    this.models = host.view(this);
    this.signal.addEventListener("abort", this.dispose, { once: true });
    if (this.signal.aborted) this.dispose();
  }
  touch(id: string, model?: AnyModel): Captured {
    this.assertCurrent();
    let captured = this.captures.get(id);
    if (!captured) {
      captured = { admission: this.host.auth.admit(id) };
      this.captures.set(id, captured);
      captured.admission.signal.addEventListener("abort", this.dispose, { once: true });
    }
    captured.admission.assertCurrent();
    if (model && !captured.opening) {
      const pinned = structuredClone(model), entry = captured;
      const open = () => {
        // Recheck the ORIGINAL synchronous admission after marker persistence.
        // auth.capture then pins its independent admission before its first await.
        entry.admission.assertCurrent(); this.assertCurrent();
        return this.host.auth.capture(pinned, { signal: this.signal });
      };
      const marker = this.markUse();
      entry.opening = (marker ? marker.then(open) : open()).then(scope => {
        if (this.disposed) { scope.dispose(); throw deny(); }
        entry.scope = scope;
        scope.signal.addEventListener("abort", this.dispose, { once: true });
        scope.assertCurrent();
        return scope;
      });
      // Rejected acquisition poisons the whole owner; retry must not renew it.
      void entry.opening.catch(() => this.dispose());
    }
    return captured;
  }
  private markUse(): Promise<void> | undefined {
    // Merely owning a sleeping schedule/permission task or reading its catalogue
    // is not a model operation. Bound the lifetime from actual authority use.
    if (this.timer === undefined) {
      this.timer = setTimeout(() => this.dispose(), this.lifetime); this.timer.unref();
    }
    if (!this.beforeUse) return undefined;
    if (!this.firstUse) {
      const callback = this.beforeUse;
      this.firstUse = Promise.resolve().then(() => {
        this.assertCurrent(); return cancellable(Promise.resolve().then(callback), this.signal);
      }).then(() => { this.assertCurrent(); });
      void this.firstUse.catch(() => this.dispose());
    }
    return this.firstUse;
  }
  /** Auth-only use also pins its provider before awaiting the shared marker. */
  async authorize(id: string): Promise<void> {
    const admission = this.touch(id).admission;
    const marker = this.markUse();
    if (marker) await marker;
    admission.assertCurrent(); this.assertCurrent();
  }
  async scope(model: AnyModel): Promise<NativeModelOperation> {
    model = structuredClone(model);
    const captured = this.touch(model.provider, model);
    const scope = await captured.opening!;
    await this.assertFresh();
    if (scope.mode === "host-transport") this.host.auth.assertModel(model);
    return scope;
  }
  assertCurrent = (): void => {
    if (this.disposed || this.signal.aborted) throw deny();
    for (const captured of this.captures.values()) { captured.admission.assertCurrent(); captured.scope?.assertCurrent(); }
  };
  assertFresh = async (): Promise<void> => {
    this.assertCurrent();
    for (const captured of this.captures.values()) {
      if (captured.opening) await (await captured.opening).assertFresh();
      this.assertCurrent();
    }
  };
  dispose = (): void => {
    if (this.disposed) return;
    this.disposed = true; clearTimeout(this.timer);
    this.signal.removeEventListener("abort", this.dispose);
    for (const captured of this.captures.values()) {
      captured.admission.signal.removeEventListener("abort", this.dispose);
      captured.scope?.signal.removeEventListener("abort", this.dispose);
      captured.scope?.dispose(); captured.admission.dispose();
    }
    this.owner.abort();
  };
}

/**
 * Host owns registration/credentials. Only .models (immutable public interface)
 * and beginModelOperation's structural owner go to the native Harness.
 * This object and NativeModelAuth never go to extensions/model code.
 */
export class NativeModels {
  readonly models: Models;
  private readonly engine;
  private readonly providers = new Map<string, Provider>();
  private readonly versions = new Map<string, number>();
  private readonly catalogues = new Map<string, { source: readonly AnyModel[]; snapshot: CatalogueSnapshot }>();
  private readonly vaultCatalogues = new Map<string, CatalogueSnapshot | null>();
  private readonly credentials: CredentialStore;
  private readonly authContext: NonNullable<CreateModelsOptions["authContext"]>;
  private readonly identity: CreateModelsOptions["identity"];
  private readonly operations = new Set<Operation>();
  private closed = false;

  constructor(readonly auth: NativeModelAuth, options: CreateModelsOptions = {}) {
    const credentials = options.credentials ?? new InMemoryCredentialStore();
    this.credentials = credentials;
    this.authContext = options.authContext ?? defaultProviderAuthContext();
    this.identity = options.identity;
    this.engine = createModels({ ...options, authContext: this.authContext, credentials: {
      read: (id, input) => this.legacy(id, input?.signal, signal => credentials.read(id, { signal })),
      list: input => credentials.list(input),
      modify: async (id, change, input) => {
        this.assertOpen();
        const admission = this.auth.admit(id);
        try {
          if (admission.mode !== "legacy") throw deny();
          // Preserve native OAuth's lock-wait-only signal. Once rotation starts,
          // it may persist; subsequent toAuth/getAuth/dispatch still cannot export it.
          try { return await credentials.modify(id, async current => {
            admission.assertCurrent(); input?.signal?.throwIfAborted();
            return change(current);
          }, input); } finally { admission.assertCurrent(); }
        } finally { admission.dispose(); }
      },
      delete: (id, input) => this.legacy(id, input?.signal, signal => credentials.delete(id, { signal })),
    } });
    // Only constructors in this native 1.5 module establish initial native source.
    for (const provider of builtinProviders()) this.install(provider);
    this.models = this.view();
  }
  private assertOpen(): void { if (this.closed) throw deny(); }
  private install(provider: Provider): void {
    this.clearCatalogue(provider.id);
    this.versions.set(provider.id, (this.versions.get(provider.id) ?? 0) + 1);
    this.providers.set(provider.id, provider);
    this.engine.setProvider(this.guardedProvider(provider, true));
  }
  setProvider(provider: Provider): void { this.assertOpen(); this.auth.invalidate(provider.id); this.install(provider); }
  deleteProvider(id: string): void { this.assertOpen(); this.auth.invalidate(id); this.clearCatalogue(id); this.versions.set(id, (this.versions.get(id) ?? 0) + 1); this.providers.delete(id); this.engine.deleteProvider(id); }
  clearProviders(): void { for (const id of this.providers.keys()) this.deleteProvider(id); }
  private clearCatalogue(id: string): void { this.catalogues.delete(id); this.vaultCatalogues.delete(id); }
  private vaultCatalogue(id: string): CatalogueSnapshot | null {
    const cached = this.vaultCatalogues.get(id);
    if (cached !== undefined) return cached;
    let catalogue: CatalogueSnapshot | null;
    try { catalogue = freezeCatalogue(this.auth.catalog(id)); } catch { catalogue = null; }
    this.vaultCatalogues.set(id, catalogue);
    return catalogue;
  }
  hasVaultCatalogue(id: string): boolean { this.assertOpen(); return this.vaultCatalogue(id) !== null; }
  private catalogue(id: string, admission: NativeAdmission): CatalogueSnapshot {
    if (admission.mode === "host-transport") {
      const catalogue = this.vaultCatalogue(id);
      if (!catalogue) throw deny();
      return catalogue;
    }
    const source = this.engine.getAllModels(id);
    const cached = this.catalogues.get(id);
    // Some SDK providers rebuild only the outer array on every getter call.
    // Compare the published entries, and copy/freeze only when they change.
    if (cached && source.length === cached.source.length && source.every((entry, index) => entry === cached.source[index])) return cached.snapshot;
    const snapshot = freezeCatalogue(source);
    this.catalogues.set(id, { source: [...source], snapshot });
    return snapshot;
  }
  /** One credential read/check for the Settings projection, using the same snapshot
   * for provenance and provider model filtering. Never exports the credential. */
  async legacyMetadata(id: string, caller: AbortSignal): Promise<{
    auth?: AuthCheck; storedApiKey: boolean; modelIds: readonly string[];
  }> {
    return this.legacy(id, caller, async signal => {
      const provider = this.providers.get(id);
      if (!provider) return { storedApiKey: false, modelIds: [] };
      const credential = await this.credentials.read(id, { signal });
      signal.throwIfAborted();
      const storedApiKey = credential?.type === "api_key";
      let auth: AuthCheck | undefined;
      if (credential?.type === "oauth") {
        if (provider.auth.oauth) auth = { type: "oauth" };
      } else if (provider.auth.apiKey) {
        const apiKey = provider.auth.apiKey;
        const input = { ctx: { ...this.authContext }, credential: credential && structuredClone(credential), signal };
        if (apiKey.check) auth = await apiKey.check(input);
        else {
          const resolved = await apiKey.resolve(input);
          if (resolved) auth = { type: "api_key", source: resolved.source };
        }
      }
      signal.throwIfAborted();
      if (!auth) return { storedApiKey, modelIds: [] };
      // Match the native driver's getAllAvailable precedence for provider filters.
      const all = provider.getAllModels?.() ?? provider.getModels();
      const models = provider.filterAllModels?.(all, credential) ?? all;
      const allowed = !provider.filterAllModels && provider.filterModels
        ? new Set(provider.filterModels(provider.getModels(), credential).map(model => model.id)) : undefined;
      const modelIds = models.filter(model => isModelType(model, "chat") && (!allowed || allowed.has(model.id))).map(model => model.id);
      return { auth, storedApiKey, modelIds };
    });
  }
  /** Call after explicit external key/account store changes or authoritative reload. */
  credentialChanged(id: string): void { this.assertOpen(); this.auth.credentialChanged(id); }
  async beginModelOperation(input: BeginModelOperation = {}): Promise<HostModelOperation> {
    input = { ...input, model: input.model && { ...input.model } };
    const operation = this.newOperation(input);
    try {
      if (input.model) {
        const model = operation.models.getModel(input.model.provider, input.model.modelId);
        if (!model) throw deny();
        await operation.scope(model);
      }
      await operation.assertFresh();
      // Export ONLY the structural owner. The internal instance also has source/
      // scope bookkeeping; returning it would expose those as JS properties.
      return Object.freeze({ models: operation.models, signal: operation.signal,
        assertCurrent: operation.assertCurrent, assertFresh: operation.assertFresh, dispose: operation.dispose,
      });
    } catch { operation.dispose(); throw deny(); }
  }
  private newOperation(input: BeginModelOperation): Operation {
    this.assertOpen();
    const operation = new Operation(this, input);
    this.operations.add(operation);
    operation.signal.addEventListener("abort", () => this.operations.delete(operation), { once: true });
    if (operation.signal.aborted) this.operations.delete(operation);
    return operation;
  }
  private async legacy<T>(id: string, caller: AbortSignal | undefined, call: (signal: AbortSignal) => Promise<T>, persistence = false): Promise<T> {
    this.assertOpen();
    const admission = this.auth.admit(id);
    try {
      if (admission.mode !== "legacy") throw deny();
      const signal = persistence ? (caller ?? new AbortController().signal) : combine(admission.signal, caller);
      signal.throwIfAborted(); admission.assertCurrent();
      try { const work = call(signal); return await (persistence ? work : cancellable(work, signal)); }
      finally { if (!persistence) { admission.assertCurrent(); signal.throwIfAborted(); } }
    } finally { admission.dispose(); }
  }
  /** Guard raw callbacks even if retained. Internal OAuth refresh may persist rotation. */
  private guardedProvider(provider: Provider, persistence: boolean, parent?: Operation): Provider {
    const id = provider.id, apiKey = provider.auth.apiKey, oauth = provider.auth.oauth;
    const version = this.versions.get(id);
    const assertRegistration = () => { this.assertOpen(); parent?.assertCurrent(); if (this.versions.get(id) !== version || this.providers.get(id) !== provider) throw deny(); };
    const legacy = <T>(providerId: string, caller: AbortSignal | undefined, call: (signal: AbortSignal) => Promise<T>, persist = false, metadata = false) => {
      assertRegistration(); if (!metadata) parent?.touch(id);
      return this.legacy(providerId, combine(caller, parent?.signal), async signal => {
        if (parent && !metadata) await parent.authorize(id);
        assertRegistration();
        try { return await call(signal); }
        finally { if (!persist) { assertRegistration(); await parent?.assertFresh(); } }
      }, persist);
    };
    const checkLegacy = () => { assertRegistration(); const a = this.auth.admit(id); try { if (a.mode !== "legacy") throw deny(); a.assertCurrent(); } finally { a.dispose(); } };
    return {
      id, name: provider.name, baseUrl: provider.baseUrl,
      getModels: () => { checkLegacy(); const models = provider.getModels(); checkLegacy(); return models; },
      getAllModels: () => { checkLegacy(); const models = provider.getAllModels?.() ?? provider.getModels(); checkLegacy(); return models; },
      auth: {
        ...(apiKey ? { apiKey: { name: apiKey.name,
          check: apiKey.check && (input => {
            input = { ...input, ctx: { ...input.ctx }, credential: input.credential && structuredClone(input.credential) };
            return legacy(id, input.signal, signal => apiKey.check!({ ...input, signal }), false, true);
          }),
          resolve: input => {
            input = { ...input, ctx: { ...input.ctx }, credential: input.credential && structuredClone(input.credential) };
            return legacy(id, input.signal, signal => apiKey.resolve({ ...input, signal }));
          },
          login: apiKey.login && (input => legacy(id, input.signal, signal => apiKey.login!({ ...input, signal }))),
        } } : {}),
        ...(oauth ? { oauth: { name: oauth.name, isSubscription: oauth.isSubscription, loginLabel: oauth.loginLabel,
          login: (input, options) => legacy(id, input.signal, signal => oauth.login({ ...input, signal }, options)),
          refresh: (credential, signal) => {
            credential = structuredClone(credential);
            return legacy(id, signal, effective => oauth.refresh(credential, effective), persistence);
          },
          toAuth: credential => {
            credential = structuredClone(credential);
            return legacy(id, undefined, () => oauth.toAuth(credential));
          },
        } } : {}),
      },
      // Provider getters use the facade streams below, not these raw implementations.
      stream: (model, context, options) => { checkLegacy(); return provider.stream(model, context, options); },
      streamSimple: (model, context, options) => { checkLegacy(); return provider.streamSimple(model, context, options); },
      fetchDeferred: provider.fetchDeferred && ((model, handle, options) => { checkLegacy(); return provider.fetchDeferred!(model, handle, options); }),
      cancelDeferred: provider.cancelDeferred && ((model, handle, options) => legacy(id, options?.signal, signal => provider.cancelDeferred!(model, handle, { ...options, signal }))),
      generateImages: provider.generateImages && ((model, context, options) => legacy(id, options?.signal, signal => provider.generateImages!(model, context, { ...options, signal }))),
      classify: provider.classify && ((model, context, options) => legacy(id, options?.signal, signal => provider.classify!(model, context, { ...options, signal }))),
      refreshModelsAuth: provider.refreshModelsAuth,
      refreshModels: provider.refreshModels && (input => legacy(id, input.signal, signal => provider.refreshModels!({ ...input, signal,
        publish: publication => legacy(id, signal, () => input.publish(publication)),
      }))),
      filterModels: provider.filterModels && ((models, credential) => { checkLegacy(); const result = provider.filterModels!(models, credential); checkLegacy(); return result; }),
      filterAllModels: provider.filterAllModels && ((models, credential) => { checkLegacy(); const result = provider.filterAllModels!(models, credential); checkLegacy(); return result; }),
    };
  }

  /** Each view closes over its optional logical owner. No mutable registration API. */
  view(parent?: Operation): Models {
    const admit = (id: string, track = true) => {
      this.assertOpen(); parent?.assertCurrent();
      if (parent && track) return parent.touch(id).admission;
      return this.auth.admit(id);
    };
    const sync = <T>(id: string, call: (admission: NativeAdmission) => T): T => {
      // Catalogue enumeration must not enroll every unrelated provider in a task.
      const admission = admit(id, false);
      try { admission.assertCurrent(); const result = call(admission); admission.assertCurrent(); parent?.assertCurrent(); return result; }
      finally { admission.dispose(); }
    };
    const asyncCall = async <T>(id: string, input: AuthOperationOptions | undefined, call: (admission: NativeAdmission, signal: AbortSignal) => Promise<T>, track = true): Promise<T> => {
      const admission = admit(id, track), signal = combine(parent?.signal, admission.signal, input?.signal, parent ? undefined : AbortSignal.timeout(300_000));
      try {
        admission.assertCurrent(); signal.throwIfAborted();
        try {
          if (parent && track) await parent.authorize(id);
          admission.assertCurrent(); signal.throwIfAborted();
          return await cancellable(call(admission, signal), signal);
        }
        finally { admission.assertCurrent(); signal.throwIfAborted(); await parent?.assertFresh(); }
      } finally { if (!parent || !track) admission.dispose(); }
    };
    const ids = (id?: string) => id === undefined ? [...this.providers.keys()] : [id];
    const catalog = (id: string) => sync(id, admission => this.catalogue(id, admission));
    const owner = (signal?: AbortSignal) => parent ?? this.newOperation({ signal });
    const release = (operation: Operation) => { if (!parent) operation.dispose(); };
    const chat = (model: Model<Api>, context: Parameters<Models["streamSimple"]>[1], options: (StreamOptions & ModelsRequestTransforms) | undefined,
      kind: "stream" | "simple" | "deferred", handle?: Parameters<Models["streamDeferred"]>[1]) => {
      model = structuredClone(model);
      context = structuredClone(context);
      // Lossless: non-object tool schemas travel in an `args` envelope where the API needs it.
      const unwrapToolCalls = applyToolSchemaEnvelope(model.api, context);
      const extractUsage = applyToolUsage(context);
      options = pinnedOptions(options);
      handle = handle && structuredClone(handle);
      let operation: Operation;
      try { operation = owner(options?.signal); }
      catch { const failed = new FencedStream(model, options?.signal, () => {}); failed.fail(); return failed; }
      const consumer = new AbortController();
      const requestSignal = combine(operation.signal, consumer.signal, options?.signal);
      const requestGuard: Guard = {
        signal: requestSignal,
        assertCurrent: () => { requestSignal.throwIfAborted(); operation.assertCurrent(); },
        assertFresh: async () => { requestSignal.throwIfAborted(); await operation.assertFresh(); requestSignal.throwIfAborted(); },
      };
      const output = new FencedStream(model, options?.signal, () => { consumer.abort(); release(operation); });
      output.attach(requestGuard);
      // Do not await before admission/physical source capture.
      let opening: Promise<NativeModelOperation>;
      try {
        if (!isModelType(model, "chat")) throw deny();
        if (kind === "deferred") { if (!handle) throw deny(); assertDeferred(model, handle); }
        opening = operation.scope(model);
      } catch { output.fail(); return output; }
      void (async () => {
        try {
          const scope = await opening;
          const effective = fenced({ ...options }, requestGuard);
          let source: AssistantMessageEventStream;
          if (scope.mode === "host-transport") {
            if (kind === "deferred" || ("deferred" in effective && effective.deferred)) throw deny();
            assertOverrides(options);
            const provider = this.auth.provider(model);
            if (options?.transformHeaders) {
              const headers = await cancellable(Promise.resolve(options.transformHeaders({})), requestSignal);
              await requestGuard.assertFresh();
              if (!headers || Object.keys(headers).length) throw deny();
            }
            const { transformHeaders: _headers, transport: _transport, ...rest } = effective;
            const guard: Guard = {
              signal: requestSignal,
              assertCurrent: () => { requestGuard.assertCurrent(); this.auth.assertModel(model); },
              assertFresh: async () => { await requestGuard.assertFresh(); this.auth.assertModel(model); },
            };
            const selected = { ...fenced(rest, guard), identity: mergeClientIdentity(this.identity, rest.identity),
              onProviderStreamEvent: hook(rest.onProviderStreamEvent, guard),
              authentication: { mode: "host-transport" as const, fetch: this.transport(scope, guard) } };
            const transcript = normalizeContext(context);
            await guard.assertFresh();
            source = kind === "simple" ? provider.streamSimple(model, transcript, selected) : provider.stream(model, transcript, selected);
          } else {
            if (options && "authentication" in options && options.authentication !== undefined) throw deny();
            const legacyOptions = { ...effective, onProviderStreamEvent: hook(effective.onProviderStreamEvent, requestGuard),
              transformHeaders: hook(effective.transformHeaders, requestGuard) };
            source = kind === "deferred" && handle ? this.engine.streamDeferred(model, handle, legacyOptions)
              : kind === "simple" ? this.engine.streamSimple(model, context, legacyOptions) : this.engine.stream(model, context, legacyOptions);
          }
          for await (const event of source) {
            await requestGuard.assertFresh();
            const presented = extractUsage(event);
            unwrapToolCalls(presented);
            output.push(presented);
            if (event.type === "done" || event.type === "error") return;
          }
          throw deny();
        } catch { output.fail(); }
      })();
      return output;
    };
    const facade: Models = {
      getProviders: () => { this.assertOpen(); parent?.assertCurrent(); return ids().map(id => facade.getProvider(id)!).filter(Boolean); },
      getProvider: id => sync(id, admission => {
        const raw = this.providers.get(id);
        if (!raw) return undefined;
        if (admission.mode === "host-transport") {
          // Bound getters must never become legacy credential exporters after a mode switch.
          const bound = <T>(call: () => T) => sync(id, current => { if (current.mode !== "host-transport") throw deny(); return call(); });
          return Object.freeze<Provider>({ id, name: raw.name,
            getModels: () => bound(() => facade.getModels(id)), getAllModels: () => bound(() => facade.getAllModels(id)),
            auth: Object.freeze({ apiKey: Object.freeze({ name: "Host transport",
              check: () => bound(() => facade.checkAuth(id)), resolve: () => bound(() => facade.getAuth(id)),
            }) }),
            stream: () => { throw deny(); }, streamSimple: () => { throw deny(); },
          });
        }
        const guarded = this.guardedProvider(raw, false, parent);
        const version = this.versions.get(id);
        const retained = <T>(call: () => T): T => {
          const admission = this.auth.admit(id);
          try {
            parent?.assertCurrent();
            if (admission.mode !== "legacy" || this.providers.get(id) !== raw || this.versions.get(id) !== version) throw deny();
            const result = call(); admission.assertCurrent(); return result;
          } finally { admission.dispose(); }
        };
        return Object.freeze<Provider>({ ...guarded,
          getModels: () => retained(() => facade.getModels(id)), getAllModels: () => retained(() => facade.getAllModels(id)),
          stream: <T extends Api>(model: Model<T>, context: Parameters<Models["stream"]>[1], options?: ApiStreamOptions<T>) => {
            const transforms: ModelsRequestTransforms = {};
            return retained(() => facade.stream<T>(model, context, options === undefined ? undefined : Object.assign({}, options, transforms)));
          },
          streamSimple: (model, context, options) => retained(() => facade.streamSimple(model, context, options)),
          fetchDeferred: guarded.fetchDeferred && ((model, handle, options) => retained(() => facade.streamDeferred(model, handle, options))),
          cancelDeferred: guarded.cancelDeferred && ((model, handle, options) => retained(() => facade.cancelDeferred(model, handle, options))),
          generateImages: guarded.generateImages && ((model, context, options) => retained(() => facade.generateImages(model, context, options))),
          classify: guarded.classify && ((model, context, options) => retained(() => facade.classify(model, context, options))),
        });
      }),
      getAllModels: id => id === undefined ? ids().flatMap(provider => catalog(provider).all) : catalog(id).all,
      getModels: id => id === undefined ? ids().flatMap(provider => catalog(provider).chat) : catalog(id).chat,
      getModel: (id, modelId) => structuredClone(facade.getModels(id).find(model => model.id === modelId)),
      getModelsOfType: (type, id) => facade.getAllModels(id).filter(model => isModelType(model, type)),
      getModelOfType: (type, id, modelId) => structuredClone(facade.getModelsOfType(type, id).find(model => model.id === modelId)),
      refresh: async options => {
        const errors = new Map<string, Error>();
        await Promise.all((options?.providers ?? ids()).map(async id => {
          try { await asyncCall(id, options, async (admission, signal) => {
            if (admission.mode === "host-transport") { this.auth.catalog(id); return; }
            const result = await this.engine.refresh({ ...options, providers: [id], signal });
            const error = result.errors.get(id); if (error) throw error;
          }, Boolean(this.providers.get(id)?.refreshModels) && !this.auth.selected(id)); } catch (error) { errors.set(id, error instanceof Error ? error : deny()); }
        }));
        return { aborted: options?.signal?.aborted === true || parent?.signal.aborted === true, errors };
      },
      checkAuth: (id, options) => asyncCall(id, options, async (admission, signal) => {
        if (admission.mode === "host-transport") return this.auth.status(id) ? { type: "api_key" as const, source: "host transport" } : undefined;
        return this.engine.checkAuth(id, { signal });
      }, false),
      getAuth: (value: string | AnyModel, options?: Parameters<Models["getAuth"]>[1]): Promise<AuthResult | undefined> => {
        value = typeof value === "string" ? value : structuredClone(value);
        options = options && { ...options, env: options.env && structuredClone(options.env) };
        const id = typeof value === "string" ? value : value.provider;
        return asyncCall(id, options, async (admission, signal) => {
          if (admission.mode === "host-transport") {
            assertOverrides(options);
            if (typeof value !== "string") this.auth.assertModel(value);
            if (!this.auth.status(id)) throw deny();
            return { auth: { mode: "host-transport" as const }, source: "host transport" };
          }
          return typeof value === "string" ? this.engine.getAuth(value, { ...options, signal }) : this.engine.getAuth(value, { ...options, signal });
        }, !this.auth.selected(id));
      },
      getAvailable: async (id, options) => (await facade.getAllAvailable(id, options)).filter(model => isModelType(model, "chat")),
      getAvailableOfType: async (type, id, options) => (await facade.getAllAvailable(id, options)).filter(model => isModelType(model, type)),
      getAllAvailable: async (id, options) => (await Promise.all(ids(id).map(provider => asyncCall(provider, options, async (admission, signal) => {
        if (admission.mode === "host-transport") return this.auth.status(provider) ? catalog(provider).all : [];
        return this.engine.getAllAvailable(provider, { signal });
      }, false)))).flat(),
      login: async (id, type, interaction, options) => {
        interaction = { ...interaction }; options = options && { ...options };
        const credential = await asyncCall(id, interaction, (admission, signal) => {
          if (admission.mode !== "legacy") throw deny();
          return this.engine.login(id, type, { ...interaction, signal,
            prompt: async prompt => { admission.assertCurrent(); const result = await interaction.prompt(prompt); admission.assertCurrent(); return result; },
            notify: event => { admission.assertCurrent(); interaction.notify(event); admission.assertCurrent(); },
          }, options);
        }, !this.auth.selected(id));
        // The explicit edit is committed and asyncCall has released its temporary
        // admission. Rotate only NOW, so the successful edit is not self-denied.
        // A scoped parent is intentionally revoked before this method returns.
        this.credentialChanged(id);
        return credential;
      },
      logout: async (id, options) => {
        options = options && { ...options };
        await asyncCall(id, options, (admission, signal) => {
          if (admission.mode !== "legacy") throw deny(); return this.engine.logout(id, { signal });
        }, !this.auth.selected(id));
        this.credentialChanged(id);
      },
      stream: (model, context, options) => chat(model, context, options, "stream"),
      streamSimple: (model, context, options) => chat(model, context, options, "simple"),
      complete: (model, context, options) => facade.stream(model, context, options).result(),
      completeSimple: (model, context, options) => facade.streamSimple(model, context, options).result(),
      streamDeferred: (model, handle, options) => chat(model, { messages: [] }, options, "deferred", handle),
      fetchDeferred: (model, handle, options) => facade.streamDeferred(model, handle, options).result(),
      cancelDeferred: async (model, handle, options) => {
        model = structuredClone(model); handle = structuredClone(handle); options = pinnedOptions(options);
        assertDeferred(model, handle);
        const operation = owner(options?.signal);
        try {
          const scope = await operation.scope(model);
          if (scope.mode !== "legacy") throw deny();
          const guard = withSignal(operation, options?.signal);
          await cancellable(this.engine.cancelDeferred(model, handle, fenced({ ...options }, guard)), guard.signal);
          await guard.assertFresh();
        } finally { release(operation); }
      },
      classify: async (model, context, options) => {
        model = structuredClone(model); context = structuredClone(context); options = pinnedOptions(options);
        let operation: Operation | undefined;
        try {
          operation = owner(options?.signal);
          if (!isModelType(model, "classifier") || (context.images?.length && !model.input.includes("image"))) throw deny();
          const scope = await operation.scope(model);
          const requestGuard = withSignal(operation, options?.signal);
          let result: ClassifierResult;
          if (scope.mode === "host-transport") {
            assertOverrides(options);
            const provider = this.auth.provider(model);
            if (!provider.classify) throw deny();
            if (options?.transformHeaders) {
              const headers = await cancellable(Promise.resolve(options.transformHeaders({})), requestGuard.signal); await requestGuard.assertFresh();
              if (!headers || Object.keys(headers).length) throw deny();
            }
            const { transformHeaders: _headers, ...rest } = options ?? {};
            const guard: Guard = { signal: requestGuard.signal,
              assertCurrent: () => { requestGuard.assertCurrent(); this.auth.assertModel(model); },
              assertFresh: async () => { await requestGuard.assertFresh(); this.auth.assertModel(model); },
            };
            result = await cancellable(provider.classify(model, context, { ...fenced(rest, guard), identity: mergeClientIdentity(this.identity, rest.identity), authentication: { mode: "host-transport", fetch: this.transport(scope, guard) } }), guard.signal);
            this.auth.assertModel(model);
          } else {
            if (options && "authentication" in options && options.authentication !== undefined) throw deny();
            result = await cancellable(this.engine.classify(model, context, { ...fenced({ ...options }, requestGuard), transformHeaders: hook(options?.transformHeaders, requestGuard) }), requestGuard.signal);
          }
          await requestGuard.assertFresh(); return result;
        } catch { return this.classifierFailure(model, options?.signal); }
        finally { if (operation) release(operation); }
      },
      generateImages: async (model, context, options) => {
        model = structuredClone(model); context = structuredClone(context); options = pinnedOptions(options);
        let operation: Operation | undefined;
        try {
          operation = owner(options?.signal);
          const scope = await operation.scope(model);
          if (scope.mode !== "legacy" || (options && "authentication" in options && options.authentication !== undefined)) throw deny();
          const guard = withSignal(operation, options?.signal);
          const result = await cancellable(this.engine.generateImages(model, context, { ...fenced({ ...options }, guard), transformHeaders: hook(options?.transformHeaders, guard) }), guard.signal);
          await guard.assertFresh(); return result;
        } catch { return this.imageFailure(model, options?.signal); }
        finally { if (operation) release(operation); }
      },
    };
    return Object.freeze(facade);
  }

  /** Fence body lifetime in addition to the Vault transport's exact plan/revision checks. */
  private transport(scope: NativeModelOperation, operation: Guard): typeof fetch {
    return async (input, init) => {
      await operation.assertFresh();
      const signal = combine(operation.signal, scope.signal, init?.signal, input instanceof Request && init?.signal === undefined ? input.signal : undefined);
      let response: Response | undefined;
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      try {
        signal.throwIfAborted();
        response = await scope.fetch(input, { ...init, signal });
        await operation.assertFresh(); signal.throwIfAborted();
        if (!response.body) return response;
        reader = response.body.getReader();
        const upstream = reader;
        const abort = () => { void upstream.cancel().catch(() => undefined); };
        signal.addEventListener("abort", abort, { once: true });
        const cleanup = () => signal.removeEventListener("abort", abort);
        const body = new ReadableStream<Uint8Array>({
          pull: async controller => {
            try {
              signal.throwIfAborted(); await operation.assertFresh();
              const next = await upstream.read();
              signal.throwIfAborted(); await operation.assertFresh();
              if (next.done) { cleanup(); controller.close(); } else controller.enqueue(next.value);
            } catch { cleanup(); abort(); controller.error(deny()); }
          },
          cancel: async () => { try { await upstream.cancel(); } finally { cleanup(); } },
        });
        return new Response(body, { status: response.status, headers: response.headers });
      } catch {
        void (reader ? reader.cancel() : response?.body?.cancel())?.catch(() => undefined);
        throw deny();
      }
    };
  }
  private classifierFailure(model: Parameters<Models["classify"]>[0], signal?: AbortSignal): ClassifierResult {
    return { api: model.api, provider: model.provider, model: model.id,
      answers: {}, stopReason: signal?.aborted ? "aborted" : "error", errorMessage: "Host model operation failed or was revoked", timestamp: Date.now() };
  }
  private imageFailure(model: Parameters<Models["generateImages"]>[0], signal?: AbortSignal): AssistantImages {
    return { api: model.api, provider: model.provider, model: model.id,
      output: [], stopReason: signal?.aborted ? "aborted" : "error", errorMessage: "Host model operation failed or was revoked", timestamp: Date.now() };
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const operation of this.operations) operation.dispose();
    this.operations.clear(); this.auth.close();
  }
}
