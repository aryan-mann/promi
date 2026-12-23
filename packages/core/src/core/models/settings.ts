import {
  clampThinkingLevel, getSupportedThinkingLevels,
  type Api, type AuthCheck, type AuthEvent, type AuthPrompt, type Model,
  type ModelThinkingLevel, type Provider,
} from "@promi/runtime/models";
import {
  modelProviderUpdateSchema, modelProviderOAuthResponseSchema, modelProviderOAuthStateSchema,
  type ModelCatalogRefreshResult, type ModelProviderOAuthState,
  type ModelProviderState, type ModelProviderUpdate, type ModelRef,
} from "@promi/protocol";
import type { ProductConfigStore } from "../config/store.js";
import type { NativeJudgePolicy } from "../security/judge-binding.js";
import type { NativeModels } from "./models.js";
import type { PrivateSlotScope } from "../vault/private-slots.js";

/** Product preferences only; not a model engine or Coding Agent settings facade. */
export interface NativeModelPreferences {
  /** Stable profile-local installation identity, created lazily by supported OAuth flows. */
  getDeviceId?(): string;
  reload?(): void;
  read(): { provider?: string; modelId?: string; thinkingLevel?: ModelThinkingLevel };
  save(value: { provider: string; modelId: string; thinkingLevel?: ModelThinkingLevel }): void;
}
interface Status {
  epoch: number;
  revision: number;
  auth?: AuthCheck;
  storedApiKey: boolean;
  available: ReadonlySet<string>;
}
interface Attempt {
  controller: AbortController;
  state: ModelProviderOAuthState;
  prompt?: { resolve(value: string): void; reject(): void };
}
const compare = (a: { name: string; id: string }, b: { name: string; id: string }) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
const ref = (provider: string, id: string) => `${provider}/${id}`;
/** Only the first slash separates the provider. Model IDs can themselves contain slashes. */
export function parseChatModelRef(value: string): ModelRef | undefined {
  const slash = value.indexOf("/");
  if (slash <= 0 || slash === value.length - 1) return undefined;
  return { provider: value.slice(0, slash), id: value.slice(slash + 1) };
}

/** Explicit false wins over every implicit default; inherited keys are never grants. */
function visibilityOverride(overrides: Record<string, boolean>, id: string): boolean | undefined {
  return Object.hasOwn(overrides, id) ? overrides[id] : undefined;
}

/** Only an explicit Settings choice may enable a currently hidden model. Neither
 * that action nor chat admission can enable a provider or bypass availability. */
function chatSelectionAvailable(
  provider: Pick<ModelProviderState, "enabled" | "configured" | "models"> | undefined,
  id: string, effort?: ModelThinkingLevel, mode: "use" | "enable" = "use",
): boolean {
  if (!provider?.enabled || !provider.configured) return false;
  const model = provider.models.find(model => model.id === id && model.available && (mode === "enable" || model.enabled));
  return !!model && (effort === undefined || model.supportedThinkingLevels?.includes(effort) === true);
}
export const MAX_DEFAULT_ENABLED_PROVIDER_MODELS = 20;
export function modelEnabledByDefault(count: number, index: number): boolean { return count <= MAX_DEFAULT_ENABLED_PROVIDER_MODELS || index < 5; }
const preferred = ["openrouter", "anthropic", "openai", "openai-codex", "google"];
const unavailable = () => new Error("Model settings changed or are unavailable. Review Settings and try again.");
// Submitting the API-key form explicitly chooses a literal key, not ambient
// credentials. These SDK providers ask which mode before prompting for it.
const literalKeyMode = new Map([["amazon-bedrock", "bearer-token"], ["google-vertex", "api-key"]]);

/** Host-only product projection over the sibling worker's ACTUAL native host API. */
export class NativeModelSettings {
  private readonly providers = new Map<string, { provider: Provider; pluginId?: string }>();
  private readonly epochs = new Map<string, number>();
  private readonly statuses = new Map<string, Status>();
  private readonly attempts = new Map<string, Attempt>();
  private readonly writes = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private readonly lifetime = new AbortController();
  private refreshOwner?: AbortController;
  private readonly metadataOwners = new Map<string, object>();
  private initialCache?: Promise<unknown>;
  private readonly sortedCatalogues = new WeakMap<readonly Model<Api>[], readonly Model<Api>[]>();
  private closed = false;
  private readonly unsubscribe: () => void;
  private readonly unsubscribeConfig: () => void;

  constructor(
    private readonly host: NativeModels,
    private readonly config: ProductConfigStore,
    private readonly preferences: NativeModelPreferences,
    private readonly options: { offline?: () => boolean; timeoutMs?: number } = {},
  ) {
    for (const provider of host.models.getProviders()) this.providers.set(provider.id, { provider });
    this.unsubscribe = host.auth.slots.subscribe(() => {
      // Refresh publishes presentation even when authority did not change.
      // Per-provider revision/selection checks below reject actual stale results;
      // invalidating every in-flight read here would erase healthy availability.
      // Selection/revocation cancels private pending UI, not a model interaction.
      for (const id of this.attempts.keys()) if (host.auth.selected(id)) this.retireOAuth(id);
      this.publish();
    });
    this.unsubscribeConfig = config.subscribe(() => {
      for (const id of this.attempts.keys()) if (visibilityOverride(config.snapshot().value.models.providerOverrides, id) === false) this.retireOAuth(id);
      this.publish();
    });
  }
  get credentialAuth() { return this.host.auth; }
  private assertOpen(): void { if (this.closed) throw unavailable(); }
  private epoch(id: string): number { return this.epochs.get(id) ?? 0; }
  private signal(caller?: AbortSignal): AbortSignal {
    return AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(this.options.timeoutMs ?? 30_000), ...(caller ? [caller] : [])]);
  }
  /** Manager callback for EVERY registration event, including same-object A→B→A. */
  setProvider(provider: Provider, source: { pluginId?: string } = {}): void {
    this.assertOpen(); this.retireOAuth(provider.id);
    this.epochs.set(provider.id, this.epoch(provider.id) + 1);
    this.statuses.delete(provider.id); this.metadataOwners.delete(provider.id);
    this.host.setProvider(provider); // native factory authority is invalidated by the host, never inferred here
    this.providers.set(provider.id, { provider, ...source }); this.publish();
  }
  deleteProvider(id: string): void {
    this.assertOpen(); this.retireOAuth(id);
    this.epochs.set(id, this.epoch(id) + 1); this.metadataOwners.delete(id);
    this.host.deleteProvider(id); this.providers.delete(id); this.statuses.delete(id); this.publish();
  }
  /** Who registered provider `id`: undefined when it does not exist; no pluginId for built-in and models.json providers. */
  providerOwner(id: string): { readonly pluginId?: string } | undefined {
    const descriptor = this.providers.get(id); return descriptor && (descriptor.pluginId ? { pluginId: descriptor.pluginId } : {});
  }
  /** Load newly registered providers' model lists, respecting offline mode, then republish availability. */
  async refreshProviders(ids: readonly string[]): Promise<void> {
    this.assertOpen();
    const result = await this.host.models.refresh({ providers: ids, allowNetwork: !this.offline(), signal: this.signal() });
    if (!this.closed) await this.refreshProviderMetadata(ids);
    if (result.errors.size) throw new Error("Provider refresh failed");
  }
  private models(id: string): readonly Model<Api>[] {
    try { return this.host.models.getModels(id); } catch { return []; }
  }
  private sortedModels(id: string): readonly Model<Api>[] {
    const models = this.models(id);
    let sorted = this.sortedCatalogues.get(models);
    if (!sorted) { sorted = models.toSorted(compare); this.sortedCatalogues.set(models, sorted); }
    return sorted;
  }
  private provider(id: string): Provider | undefined {
    try { return this.host.models.getProvider(id); } catch { return undefined; }
  }
  private vaultConfigured(id: string): boolean {
    try { return this.host.auth.status(id); } catch { return false; }
  }
  private status(id: string): Status | undefined {
    const status = this.statuses.get(id);
    if (status?.epoch === this.epoch(id) && status.revision === this.host.auth.slots.revision(this.host.auth.slot(id))) return status;
    return undefined;
  }
  /** Startup restores only cached catalogues. Explicit refreshes own network access. */
  async refreshMetadata(providerId?: string): Promise<void> {
    this.assertOpen();
    if (providerId === undefined) {
      this.preferences.reload?.();
      this.initialCache ??= this.host.models.refresh({ allowNetwork: false, signal: this.signal() });
      await this.initialCache;
    }
    if (!this.closed) await this.refreshProviderMetadata(providerId === undefined ? [...this.providers.keys()] : [providerId]);
  }
  private async refreshProviderMetadata(ids: readonly string[]): Promise<void> {
    const signal = this.signal();
    const owner = {};
    await Promise.all(ids.map(async id => {
      if (!this.providers.has(id)) return;
      this.metadataOwners.set(id, owner);
      const epoch = this.epoch(id), revision = this.host.auth.slots.revision(this.host.auth.slot(id));
      if (this.host.auth.selected(id)) { this.statuses.delete(id); this.metadataOwners.delete(id); return; }
      let status: Status = { epoch, revision, storedApiKey: false, available: new Set() };
      try {
        const { auth, storedApiKey, modelIds } = await this.host.legacyMetadata(id, signal);
        status = { epoch, revision, auth, storedApiKey, available: new Set(modelIds) };
      } catch { /* Fixed unavailable state; no credential/provider diagnostic leaves this boundary. */ }
      if (this.metadataOwners.get(id) === owner) {
        this.metadataOwners.delete(id);
        if (!this.closed && epoch === this.epoch(id) && revision === this.host.auth.slots.revision(this.host.auth.slot(id))
          && !this.host.auth.selected(id)) this.statuses.set(id, status);
      }
    }));
    this.publish();
  }
  /** Ordinary Reload retains native provider freshness policy; no model/default edits. */
  async refresh(options: { allowNetwork?: boolean } = {}): Promise<void> {
    this.assertOpen();
    this.preferences.reload?.();
    // Let an already running startup cache restore finish before starting a
    // newer refresh, so the two cannot supersede each other's publications.
    await this.initialCache;
    if (this.closed) return;
    const refresh = this.host.models.refresh({ allowNetwork: options.allowNetwork !== false && !this.offline(), signal: this.signal() });
    this.initialCache ??= refresh;
    await refresh;
    if (!this.closed) await this.refreshProviderMetadata([...this.providers.keys()]);
  }
  private offline(): boolean { return this.options.offline?.() ?? process.env.PI_OFFLINE !== undefined; }
  async refreshCatalog(providerId?: string): Promise<ModelCatalogRefreshResult> {
    this.assertOpen();
    if (this.refreshOwner) throw new Error("Model lists are already refreshing");
    const targets = this.projectProviders(providerId);
    if (providerId && !targets.length) throw new Error("Unknown model provider");
    const providers: ModelCatalogRefreshResult["providers"] = targets.map(p => {
      const message = this.offline() ? "Offline mode: kept the cached list."
        : this.host.auth.selected(p.id) ? "Vault-selected providers use a static list."
        : !this.provider(p.id)?.refreshModels ? "This native provider uses a bundled or configured model list; online catalogue refresh is not supported."
        : !p.configured ? "Connect this provider before refreshing its list." : undefined;
      return { id: p.id, name: p.name, status: message ? "skipped" : "refreshed", ...(message ? { message } : {}) };
    });
    const eligible = providers.filter(p => p.status !== "skipped").map(p => p.id);
    if (!eligible.length) return { aborted: false, providers };
    const owner = new AbortController(), signal = this.signal(owner.signal);
    this.refreshOwner = owner;
    let aborted = false;
    try {
      const result = await this.host.models.refresh({ providers: eligible, force: true, allowNetwork: true, signal });
      aborted = result.aborted || signal.aborted;
      for (const p of providers) if (p.status !== "skipped" && (aborted || result.errors.has(p.id))) {
        p.status = "failed"; p.message = aborted ? "Refresh cancelled; kept the cached list." : "Refresh failed; kept the cached list.";
      }
    } catch {
      aborted = signal.aborted;
      for (const p of providers) if (p.status !== "skipped") { p.status = "failed"; p.message = "Refresh failed; kept the cached list."; }
    } finally {
      this.refreshOwner = undefined;
      if (!this.closed) await this.refreshProviderMetadata(eligible);
    }
    return { aborted, providers };
  }
  cancelCatalogRefresh(): void { this.refreshOwner?.abort(); }

  supportsImageInput(provider: string, modelId: string): boolean {
    this.assertOpen();
    return this.models(provider).find(model => model.id === modelId)?.input.includes("image") === true;
  }
  snapshot(): ModelProviderState[] {
    return this.projectProviders();
  }
  /** The same live row projection for Settings and single-provider eligibility.
   * Filter before provider/source/slot/catalogue work; never cache authority. */
  private projectProviders(requestedProvider?: string, selection?: ReturnType<NativeModelPreferences["read"]>): ModelProviderState[] {
    if (this.closed) return [];
    const config = this.config.snapshot().value.models;
    const selected = selection ?? this.preferences.read();
    const result: ModelProviderState[] = [];
    for (const [id, descriptor] of this.providers) {
      if (requestedProvider !== undefined && id !== requestedProvider) continue;
      const native = this.provider(id), models = this.sortedModels(id);
      const slot = this.host.auth.slots.cached(this.host.auth.slot(id));
      const selectedVault = this.host.auth.selected(id), status = selectedVault ? undefined : this.status(id);
      const configured = selectedVault ? this.vaultConfigured(id) : Boolean(status?.auth);
      const enabled = visibilityOverride(config.providerOverrides, id) ?? configured;
      // Keep a denied selected slot visible so a person can switch back explicitly.
      if (!models.length && !slot) continue;
      const supportsApiKey = Boolean(native?.auth.apiKey?.login) || slot !== undefined;
      const supportsOAuth = !selectedVault && Boolean(native?.auth.oauth?.login);
      if (!supportsApiKey && !supportsOAuth && !configured) continue;
      const providerModels = models.map((model, index) => ({
        id: model.id, name: model.name,
        enabled: enabled && (visibilityOverride(config.modelOverrides, ref(id, model.id)) ?? modelEnabledByDefault(models.length, index)),
        available: configured && (selectedVault || status?.available.has(model.id) === true),
        reasoning: model.reasoning, supportedThinkingLevels: getSupportedThinkingLevels(model), contextWindow: model.contextWindow,
      }));
      const selectedModelId = selected.provider === id && selected.modelId &&
        chatSelectionAvailable({ enabled, configured, models: providerModels }, selected.modelId) ? selected.modelId : undefined;
      const usesOAuth = configured && status?.auth?.type === "oauth";
      const credentialSource = status?.storedApiKey ? "stored"
        : !configured ? undefined : selectedVault ? "Vault" : usesOAuth ? "OAuth"
        : /^[A-Z][A-Z0-9]*_[A-Z0-9_]+$/u.test(status?.auth?.source ?? "") ? "your environment" : "your device";
      result.push({ id, name: descriptor.provider.name, enabled, configured, supportsApiKey, supportsOAuth, usesOAuth,
        ...(descriptor.pluginId ? { pluginId: descriptor.pluginId } : {}),
        ...(slot ? { privateCredential: { ...slot, ...(!this.host.hasVaultCatalogue(id) ? { status: "unsupported" as const } : {}) } } : {}),
        ...(credentialSource ? { credentialSource } : {}),
        ...(selectedModelId ? { selectedModelId } : {}),
        ...(this.attempts.get(id) ? { oauth: this.attempts.get(id)!.state } : {}),
        ...(id === "anthropic" ? { oauthNotice: "Unofficial subscription access; plan access and billing are not guaranteed." } : {}),
        models: providerModels,
      });
    }
    return result.sort((a, b) => {
      const ai = preferred.indexOf(a.id), bi = preferred.indexOf(b.id);
      return ai !== -1 || bi !== -1 ? (ai === -1 ? preferred.length : ai) - (bi === -1 ? preferred.length : bi) : a.name.localeCompare(b.name);
    });
  }
  private projectedProvider(id: string, selection?: ReturnType<NativeModelPreferences["read"]>): ModelProviderState | undefined {
    return this.projectProviders(id, selection).find(row => row.id === id);
  }
  chosenModel(): ModelRef | undefined {
    if (this.closed) return undefined;
    const selected = this.preferences.read();
    if (!selected.provider) return undefined;
    const row = this.projectedProvider(selected.provider, selected);
    return row?.selectedModelId ? { provider: row.id, id: row.selectedModelId } : undefined;
  }
  /** Resolve intent before checking availability. Never retry a missing, malformed
   * or disabled explicit choice with the profile default. */
  resolveChatModel(requested?: ModelRef, stored?: string): ModelRef | undefined {
    return requested ?? (stored === undefined ? this.chosenModel() : parseChatModelRef(stored));
  }
  /** Fresh exact check at each admission, including after an async boundary. */
  canUseChatModel(model: ModelRef, effort?: ModelThinkingLevel): boolean {
    return chatSelectionAvailable(this.projectedProvider(model.provider), model.id, effort);
  }
  /** Fresh-selection default, not repair of an explicit chat effort.
   * Honor the saved preference through the native SDK\'s supported-level policy. */
  defaultThinkingLevel(provider: string, modelId: string, inherited?: ModelThinkingLevel): ModelThinkingLevel {
    return this.compatibleThinkingLevel(provider, modelId, inherited ?? this.preferences.read().thinkingLevel ?? "off");
  }
  compatibleThinkingLevel(provider: string, modelId: string, preferred: ModelThinkingLevel): ModelThinkingLevel {
    this.assertOpen();
    const model = this.models(provider).find(model => model.id === modelId);
    if (!model || !getSupportedThinkingLevels(model).length) throw new Error("This model has no supported effort");
    return clampThinkingLevel(model, preferred);
  }
  /** Visibility policy only. Unlike admission, this does not require a current connection. */
  isAllowed(provider: string, modelId?: string): boolean {
    const row = this.projectedProvider(provider);
    return !!row?.enabled && (modelId === undefined || row.models.some(m => m.id === modelId && m.enabled));
  }
  isProviderAllowedForNonChat(provider: string, sessionConfigured: () => boolean = () => false): boolean {
    if (this.closed) return false;
    if (this.models(provider).length) return this.isAllowed(provider);
    // A denied Vault selection is never rescued by a visibility override or session auth.
    if (this.host.auth.selected(provider) && !this.vaultConfigured(provider)) return false;
    return visibilityOverride(this.config.snapshot().value.models.providerOverrides, provider) ?? sessionConfigured();
  }
  /** Listing and execution use the same live predicates, never a captured grant.
   * The judge separately requires a visible configured provider for either operation. */
  readonly judgePolicy = Object.freeze<NativeJudgePolicy>({
    allowed: provider => this.isProviderAllowedForNonChat(provider),
    configured: provider => this.projectedProvider(provider)?.configured === true,
    chatAllowed: (provider, id) => this.canUseChatModel({ provider, id }),
  });
  private row(id: string): ModelProviderState {
    this.assertOpen(); const row = this.projectedProvider(id);
    if (!row) throw new Error("Unknown model provider"); return row;
  }
  private setProviderEnabled(id: string, enabled: boolean): void {
    this.config.update({ models: { providerOverrides: { [id]: enabled } } });
  }
  private setModelOverrides(provider: string, models: Record<string, boolean>): void {
    const modelOverrides = Object.fromEntries(Object.entries(models).map(([id, enabled]) => [ref(provider, id), enabled]));
    this.config.update({ models: { modelOverrides } });
  }
  async selectModel(provider: string, modelId: string): Promise<ModelProviderState> {
    await this.refreshMetadata(provider);
    const row = this.row(provider);
    if (!chatSelectionAvailable(row, modelId, undefined, "enable")) throw new Error("Enable and connect this provider before choosing an available model");
    const thinkingLevel = this.defaultThinkingLevel(provider, modelId);
    this.setModelOverrides(provider, { [modelId]: true });
    this.rememberModelSelection(provider, modelId, thinkingLevel); // recheck after the visibility change
    return this.row(provider);
  }
  /** A person's chat-picker selection also becomes the default for their next chat. */
  rememberModelSelection(provider: string, modelId: string, thinkingLevel: ModelThinkingLevel): void {
    if (!chatSelectionAvailable(this.row(provider), modelId, thinkingLevel)) throw new Error("The selected model or effort is unavailable");
    this.preferences.save({ provider, modelId, thinkingLevel });
    this.publish();
  }
  selectEffort(provider: string, modelId: string, thinkingLevel: ModelThinkingLevel): void {
    const row = this.row(provider);
    if (!chatSelectionAvailable(row, modelId, thinkingLevel)) throw new Error("This effort is not available for the selected model");
    if (row.selectedModelId !== modelId) throw new Error("Choose this model before changing its default effort");
    this.preferences.save({ provider, modelId, thinkingLevel }); this.publish();
  }
  async update(id: string, input: ModelProviderUpdate, scope?: PrivateSlotScope): Promise<ModelProviderState> {
    this.assertOpen(); const update = modelProviderUpdateSchema.parse(input), known = this.row(id);
    if (this.writes.has(id)) throw new Error("Provider settings are already changing");
    this.writes.add(id);
    try {
      if (update.privateCredential) {
        this.retireOAuth(id);
        await this.host.auth.slots.select(this.host.auth.slot(id), update.privateCredential, scope);
        if (update.privateCredential.action === "select") this.setProviderEnabled(id, true);
      }
      if ((update.apiKey !== undefined || update.oauth || update.removeCredential) && this.host.auth.selected(id)) throw new Error("Switch explicitly to legacy credentials before changing that credential mode.");
      if (update.apiKey !== undefined) {
        this.retireOAuth(id);
        if (!known.supportsApiKey) throw new Error("This provider does not accept an API key here");
        const key = update.apiKey;
        let selected = false, prompted = false;
        try {
          await this.host.models.login(id, "api_key", {
            signal: this.signal(scope?.signal),
            prompt: async prompt => {
              if (!selected && !prompted && prompt.type === "select") {
                const mode = literalKeyMode.get(id);
                if (!mode || !prompt.options.some(option => option.id === mode)) throw unavailable();
                selected = true;
                return mode;
              }
              if (prompted || (prompt.type !== "text" && prompt.type !== "secret")) throw unavailable();
              prompted = true;
              return key;
            }, notify: () => {},
          });
        } catch { throw new Error("Credential setup failed. Review provider settings and try again."); }
        this.setProviderEnabled(id, true);
      }
      if (update.removeCredential || update.enabled === false) this.retireOAuth(id);
      if (update.removeCredential) {
        try { await this.host.models.logout(id, { signal: this.signal(scope?.signal) }); }
        catch { throw new Error("Disconnect failed. Review provider settings and try again."); }
      }
      if (update.enabled !== undefined) this.setProviderEnabled(id, update.enabled);
      if (update.models) this.setModelOverrides(id, update.models);
      if (update.oauth && update.enabled !== false) this.startOAuth(id, known);
      await this.refreshMetadata(id); return this.row(id);
    } finally { this.writes.delete(id); this.publish(); }
  }
  respondToOAuth(id: string, code: string): ModelProviderState {
    const value = modelProviderOAuthResponseSchema.parse({ code }).code;
    const attempt = this.attempts.get(id);
    if (!attempt?.prompt) throw new Error("This provider is not waiting for a sign-in code");
    attempt.prompt.resolve(value); attempt.prompt = undefined;
    attempt.state = { status: "starting", message: "Finishing sign-in…" }; this.publish(); return this.row(id);
  }
  cancelOAuth(id: string): ModelProviderState { this.retireOAuth(id); this.publish(); return this.row(id); }
  private retireOAuth(id: string): void {
    const attempt = this.attempts.get(id); if (!attempt) return;
    this.attempts.delete(id); attempt.controller.abort(); attempt.prompt?.reject();
  }
  private startOAuth(id: string, known: ModelProviderState): void {
    if (!known.supportsOAuth) throw new Error("Account sign-in is not supported here");
    const existing = this.attempts.get(id);
    if (existing && existing.state.status !== "failed") return;
    this.retireOAuth(id);
    const attempt: Attempt = { controller: new AbortController(), state: { status: "starting", message: "Preparing sign-in…" } };
    this.attempts.set(id, attempt); this.publish();
    void this.runOAuth(id, attempt);
  }
  private async runOAuth(id: string, attempt: Attempt): Promise<void> {
    try {
      await this.host.models.login(id, "oauth", {
        signal: AbortSignal.any([attempt.controller.signal, this.lifetime.signal, AbortSignal.timeout(300_000)]),
        prompt: prompt => this.answerPrompt(id, attempt, prompt),
        notify: event => this.authEvent(id, attempt, event),
      }, {
        getDeviceId: this.preferences.getDeviceId?.bind(this.preferences),
        agentName: "Promi",
      });
      if (this.attempts.get(id) !== attempt) return;
      this.attempts.delete(id); // Sign-in preserves explicitly saved disabled/model choices.
      await this.refreshMetadata(id);
    } catch {
      if (this.attempts.get(id) !== attempt) return;
      attempt.prompt?.reject(); attempt.prompt = undefined;
      attempt.state = { status: "failed", message: "Sign-in failed. Try again or cancel; no sign-in details were logged." };
    } finally { this.publish(); }
  }
  private answerPrompt(id: string, attempt: Attempt, prompt: AuthPrompt): Promise<string> {
    if (this.attempts.get(id) !== attempt) return Promise.reject(unavailable());
    if (prompt.type === "select") {
      const option = id === "anthropic" ? prompt.options.find(o => o.id === "copy_code") : prompt.options.find(o => o.id === "browser");
      if (!option) return Promise.reject(unavailable());
      return Promise.resolve(option.id);
    }
    if (prompt.type !== "manual_code" || attempt.prompt || attempt.state.status !== "awaiting_user") return Promise.reject(unavailable());
    attempt.state = { ...attempt.state, acceptsCode: true };
    const waiting = new Promise<string>((resolve, reject) => {
      const signal = AbortSignal.any([attempt.controller.signal, ...(prompt.signal ? [prompt.signal] : [])]);
      let settled = false;
      const finish = (value?: string) => {
        if (settled) return; settled = true; signal.removeEventListener("abort", abort);
        attempt.prompt = undefined;
        if (this.attempts.get(id) === attempt && attempt.state.status === "awaiting_user") attempt.state = { ...attempt.state, acceptsCode: false };
        if (value === undefined) reject(unavailable()); else resolve(value);
        this.publish();
      };
      const abort = () => finish();
      attempt.prompt = { resolve: value => finish(value), reject: () => finish() };
      signal.addEventListener("abort", abort, { once: true }); if (signal.aborted) abort();
    });
    this.publish(); return waiting;
  }
  private authEvent(id: string, attempt: Attempt, event: AuthEvent): void {
    if (this.attempts.get(id) !== attempt) return;
    // Only native authorization URLs/device codes belong in private Settings state.
    // Never publish arbitrary progress/error/instructions strings that may echo input.
    const url = event.type === "auth_url" ? event.url : event.type === "device_code" ? event.verificationUri : undefined;
    if (!url) return;
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) throw unavailable();
    const state = modelProviderOAuthStateSchema.parse({ status: "awaiting_user", authorizationUrl: url,
      ...(event.type === "device_code" ? { userCode: event.userCode } : {}), acceptsCode: Boolean(attempt.prompt) });
    attempt.state = state; this.publish();
  }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  private publish(): void { if (!this.closed) for (const listener of this.listeners) { try { listener(); } catch { /* No private diagnostics. */ } } }
  /** Does NOT close the shared host/auth/Vault; parent owns their independent lifetime. */
  close(): void {
    if (this.closed) return; this.closed = true; this.lifetime.abort(); this.refreshOwner?.abort();
    for (const id of this.attempts.keys()) this.retireOAuth(id);
    this.unsubscribe(); this.unsubscribeConfig(); this.listeners.clear(); this.statuses.clear(); this.metadataOwners.clear();
  }
}
