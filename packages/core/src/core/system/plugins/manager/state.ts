import { LiveDoc, type ConversationId, type PromptInput } from "@promi/runtime/native";
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import type { AppPaths } from "@promi/config";
import type { PluginState } from "@promi/protocol";
import type { Extension, Harness, TaskId, ToolExecutionApi } from "@promi/runtime/plugins";
import { messageUiDigest, type DiscoveredAgentPlugin } from "../manifest.js";
import { configurationAvailability } from "../configuration-availability.js";
import { PRODUCT_CONFIG_KEYS } from "../../../config/entries/index.js";
import { sourceInventory, currentSourceInventory, digest, nativeSourceIdentity, type SourceInventoryOptions } from "../source.js";
import type { NativePluginSource, NativeSettings } from "../contract.js";
import { activationPlan, activationStatus, setupProblem } from "./activation.js";
import { validateSetting } from "./helpers.js";
import type { Candidate, Config, Loaded, NativePluginManagerOptions } from "./types.js";

/** Shared manager state: saved preferences and settings, source identity, and the Settings snapshot. */
export abstract class PluginManagerState {
  // A run can span several model requests (and generation task IDs). Pin at
  // first preparation, not at HTTP submit: queued inputs, wakes and schedules
  // also pass here. These observations can only WITHHOLD, never grant access.
  protected readonly turns = new Map<ConversationId, {
    first: string; revisions: Map<string, string>; sections: Map<string, string>;
  }>();
  async preparePluginTurn(input: Pick<PromptInput, "conversationId" | "read">, ctx: Parameters<ToolExecutionApi["agent"]>[0]) {
    const id = input.conversationId;
    const run = (await input.read.snapshot(LiveDoc, id, ctx))?.run;
    if (!run) return;
    const first = run.inputs.length ? "input:" + run.inputs[0] : run.first !== undefined ? "entry:" + run.first : "task:" + run.taskId;
    if (this.turns.get(id)?.first === first) return;
    const revisions = new Map<string, string>();
    for (const [plugin, loaded] of this.loaded) {
      if (!loaded.lease.signal.aborted) revisions.set(plugin, loaded.source.revision);
    }
    this.turns.set(id, { first, revisions, sections: new Map() });
  }
  /** A late idle observation must not clear the next turn's pin. */
  observePluginTurn(id: ConversationId) {
    const observed = this.turns.get(id);
    return () => { if (observed && this.turns.get(id) === observed) this.turns.delete(id); };
  }

  /** Off switches can leave a secured but inert entry in the shared registry.
   * Omit it from dynamic root selections without touching the permission guard. */
  isDormantRegistration(extension: Extension): boolean {
    if (!extension.name.startsWith("plugin.")) return false;
    const id = extension.name.slice("plugin.".length);
    const loaded = this.loaded.get(id);
    return loaded?.extension === extension && loaded.dormant === true;
  }

  protected candidates = new Map<string, Candidate>();
  protected loaded = new Map<string, Loaded>();
  protected resourceSources = new Map<string, NativePluginSource>();
  protected readonly publicationSources = new Set<AbortController>();
  protected failures = new Map<string, string>();
  protected readonly rootDigests = new Map<string, string>();
  protected readonly listeners = new Set<() => void>();
  protected readonly hostGrants = new Map<TaskId, { revision: string; tool: string; conversation: ToolExecutionApi["conversationId"] }>();
  protected readonly incarnation = randomUUID();
  protected epoch = 0;
  protected serial: Promise<void> = Promise.resolve();
  protected harness?: Harness;
  protected closed = false;
  protected pendingMutations = 0;
  protected readonly pendingToggleConsent = new Map<string, { root: string; digest: string; commit: () => void }>();
  protected mutationReserved = false;
  protected mutationEpoch = 0;
  /** One background apply covers every change saved before it starts. */
  protected readonly reloadNeeded = new Set<string>();
  protected queuedApply: Promise<void> | undefined;
  protected queuedPreferenceOnly = false;
  protected settingsRequestRevision = 0;
  protected applying = false;
  protected readonly applyErrors = new Map<string, string>();
  protected readonly pendingApplyIds = new Set<string>();
  protected reservationReleased: Promise<void> | undefined;
  /** Monotonic owner/publication fence, including A-to-B-to-A resource changes. */
  get mutationRevision(): number { return this.mutationEpoch; }
  constructor(protected readonly paths: AppPaths, protected readonly config: Config, protected readonly options: NativePluginManagerOptions) {}

  bindHarness(harness: Harness): void {
    if (this.harness && this.harness !== harness) throw new Error("Plugin host already bound");
    this.harness = harness;
  }
  get mode(): "disabled" | undefined { return this.options.mode; }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  /** Discovery owns the selected source, even before the user enables its code. */
  documentationRoot(id: string): string | undefined { return this.candidates.get(id)?.plugin.docsRoot; }
  snapshot(): PluginState[] {
    return [...this.candidates.values()].filter(c => c.plugin.definition.visibility === "settings").map(c => {
      const p = c.plugin.definition, plan = this.plan(c, this.failures.get(p.id));
      const enabled = this.publication(c, plan) !== undefined;
      const configuration = this.configuration(p.id);
      return { id: p.id, name: p.name, description: p.description, category: p.category, source: p.source,
        ...(c.plugin.docsRoot ? { documentation: `promi://plugin/${p.id}/index.md` } : {}),
        activation: p.activation, preference: plan.preference, installed: true, enabled, canDisable: plan.canDisable,
        ...activationStatus(plan, enabled, { reloadNeeded: this.reloadNeeded.has(p.id), queued: this.pendingApplyIds.has(p.id),
          applying: this.applying && this.pendingApplyIds.has(p.id), error: this.applyErrors.get(p.id) }),
        configuration,
        ...(p.configuration ? { configurationSchema: p.configuration.schema, configurationAvailability: configurationAvailability(p.configuration.schema, process.env, configuration) } : {}),
        ...(p.configuration && enabled ? this.credentialContexts(p.id, p.configuration.schema.properties) : {}),
        ...(c.plugin.stylesheet ? { restyles: true } : {}) };
    });
  }
  abstract credentialBinding(id: string, field: string): { approvalContext: string; endpoint: string };
  /** Settings echoes a publication-specific context, never a reusable Vault consumer. */
  private credentialContexts(id: string, properties: Readonly<Record<string, { type: string; format?: string }>>): { credentialConsumers?: Record<string, { consumer: string; endpoint: string }> } {
    const contexts: Record<string, { consumer: string; endpoint: string }> = {};
    for (const [field, property] of Object.entries(properties)) {
      if (property.type !== "string" || property.format !== "secret-ref") continue;
      try { const binding = this.credentialBinding(id, field); contexts[field] = { consumer: binding.approvalContext, endpoint: binding.endpoint }; } catch { /* not bindable yet */ }
    }
    return Object.keys(contexts).length ? { credentialConsumers: contexts } : {};
  }
  protected plan(candidate: Candidate, failure?: string) {
    const override = this.config.snapshot().value.plugins.overrides[candidate.plugin.definition.id];
    return activationPlan(candidate, override, this.options.setupState, failure);
  }

  /** Publication is never inferred from preference, discovery, or a same-name extension.
   * Resource-only sources have no Pi registration. Native ones must still own theirs,
   * including the original lease for uninstall/reinstall of the very same object. */
  private publication(candidate: Candidate, plan: ReturnType<typeof activationPlan>): { source: NativePluginSource; native?: Loaded } | undefined {
    if (!plan.eligible || this.closed || this.mode === "disabled") return;
    const id = candidate.plugin.definition.id;
    if (plan.code === "resource") {
      const source = this.resourceSources.get(id);
      if (source && this.resourceRevision(id, source.identity, source.epoch) === source.revision) return { source };
      return;
    }
    const native = this.loaded.get(id);
    if (!native?.installed) return;
    try { this.assertLoaded(native); } catch { return; }
    return { source: native.source, native };
  }
  protected current(id: string) {
    const candidate = this.candidates.get(id);
    return candidate && this.publication(candidate, this.plan(candidate, this.failures.get(id)));
  }
  activeSource(id: string): NativePluginSource | undefined { return this.current(id)?.source; }
  isEnabled(id: string): boolean { return this.current(id) !== undefined; }
  problem(id: string): string | undefined {
    const candidate = this.candidates.get(id);
    return candidate ? this.plan(candidate, this.failures.get(id)).problem : setupProblem(id, this.options.setupState) ?? this.failures.get(id);
  }
  packageSource(id: string): string | undefined { return this.current(id)?.native?.source.identity; }
  /** Provider ids a plugin may register; Pi packages can't declare theirs, so any unclaimed id. */
  declaredProviders(id: string): readonly string[] | "any" {
    const candidate = this.candidates.get(id);
    return candidate?.piPackage ? "any" : candidate?.declaration?.providers ?? [];
  }
  /** A Pi package plugin's code is its package folder (minus dependencies) plus the plugin itself. */
  protected inventory(root: string, piPackage: string | undefined,
    read: (root: string, options?: SourceInventoryOptions) => { digest: string; incarnation: string } = sourceInventory): { digest: string; incarnation: string } {
    if (!piPackage) return read(root);
    const plugin = read(root), code = read(piPackage, { skip: ["node_modules"], recordSymlinks: true });
    return { digest: digest(JSON.stringify(["pi-package", plugin.digest, piPackage, code.digest])), incarnation: digest(JSON.stringify([plugin.incarnation, code.incarnation])) };
  }
  /** Last published identity for cleanup and comparison. Not an execution grant. */
  source(id: string): NativePluginSource | undefined { return this.loaded.get(id)?.source ?? this.resourceSources.get(id); }
  origin(id: string): "built-in" | { root: string } | undefined {
    const c = this.candidates.get(id); return c ? c.retainedRoot ? { root: c.retainedRoot } : c.bundled ? "built-in" : { root: c.plugin.root } : undefined;
  }
  protected candidate(id: string): Candidate { const c = this.candidates.get(id); if (!c) throw new Error(`Unknown plugin: ${id}`); return c; }
  configuration(id: string): NativeSettings {
    const properties = this.candidate(id).plugin.definition.configuration?.schema.properties ?? {};
    const saved = this.config.snapshot().value.plugins.configurations[id] ?? {};
    return Object.freeze(Object.fromEntries(Object.entries(properties).map(([key, property]) => {
      try { return [key, validateSetting(property, saved[key])]; } catch { return [key, property.default]; }
    })));
  }
  numberSetting(id: string, key: string): number { const value = this.configuration(id)[key]; if (typeof value !== "number") throw new Error("Not a numeric setting"); return value; }
  booleanSetting(id: string, key: string): boolean { const value = this.configuration(id)[key]; if (typeof value !== "boolean") throw new Error("Not a boolean setting"); return value; }
  stringSetting(id: string, key: string): string { const value = this.configuration(id)[key]; if (typeof value !== "string") throw new Error("Not a string setting"); return value; }
  validateConfigurationUpdate(id: string, update: NativeSettings): Record<string, string | number | boolean> {
    const properties = this.candidate(id).plugin.definition.configuration?.schema.properties;
    if (!properties) throw new Error("Plugin has no configuration");
    const next = Object.fromEntries(Object.entries(update).map(([key, value]) => {
      const p = properties[key]; if (!p) throw new Error(`Unknown setting: ${key}`);
      return [key, validateSetting(p, value)];
    }));
    const current = this.configuration(id), merged = { ...current, ...next };
    const schema = this.candidate(id).plugin.definition.configuration!.schema;
    const availability = configurationAvailability(schema, process.env, merged);
    for (const [key, value] of Object.entries(next)) {
      const choice = availability[key]?.[String(value)];
      if (choice && !choice.available && current[key] !== value) throw new Error(choice.message ?? "Setting is unavailable");
    }
    for (const [key, property] of Object.entries(properties)) {
      if (property.type !== "string" || !property.providerModels) continue;
      const { setting, choices } = property.providerModels;
      const provider = merged[setting], model = merged[key];
      // Provider changes reset a previously selected model, including changes from chat.
      if (setting in next && provider !== current[setting] && !(key in next)) next[key] = "";
      else if (model && (typeof provider !== "string" || !Object.hasOwn(choices, provider) || !choices[provider]?.some(option => option.id === model))) {
        throw new Error(`Choose a listed ${property.title.toLocaleLowerCase()} for this provider.`);
      }
    }
    for (const [key, p] of Object.entries(properties)) {
      if (p.type !== "string" || p.format !== "model-ref") continue;
      const value = merged[key];
      if (typeof value !== "string") continue;
      if (p.modelIdProperty ? value.includes("/") || Boolean(value) !== Boolean(merged[p.modelIdProperty]) : value !== "" && !/^[^/]+\/.+$/u.test(value)) throw new Error(`${p.title} needs a provider and model`);
    }
    return next;
  }
  /** This plugin's own saved preference and settings, independent of other plugins' entries. */
  protected configSlice(id: string): string {
    const plugins = this.config.snapshot().value.plugins, saved = plugins.configurations[id] ?? {};
    return JSON.stringify([plugins.overrides[id] ?? null, Object.keys(saved).sort().map(key => [key, saved[key]])]);
  }
  /** Writes for other plugins leave a source current. Only one write is tolerated between
   * observations, so this plugin's own A -> B -> A always revokes it. */
  protected configCurrent(loaded: Loaded): boolean {
    const revision = this.config.snapshot().revisions[PRODUCT_CONFIG_KEYS.plugins];
    if (revision === loaded.configRevision) return true;
    if (revision === undefined || revision !== loaded.configRevision + 1 || this.configSlice(loaded.source.plugin) !== loaded.configSlice) return false;
    loaded.configRevision = revision;
    return true;
  }

  /** The Settings pin and the later load must describe exactly the same code. */
  protected nativeIdentity(candidate: Candidate) {
    const plugin = candidate.plugin.definition.id, root = realpathSync(candidate.plugin.root);
    const inventory = this.inventory(root, candidate.piPackage);
    const identity = nativeSourceIdentity(plugin, root, inventory.digest);
    return { plugin, root, digest: inventory.digest, identity, incarnation: inventory.incarnation };
  }

  protected describeResourceSource(plugin: DiscoveredAgentPlugin): NativePluginSource {
    const { id, root, content, identity } = this.resourceIdentity(plugin), epoch = ++this.epoch;
    return Object.freeze({ plugin: id, root, digest: content, identity, epoch, revision: this.resourceRevision(id, identity, epoch) });
  }
  protected resourceIdentity(plugin: DiscoveredAgentPlugin) {
    const id = plugin.definition.id, root = realpathSync(plugin.root), content = messageUiDigest(plugin);
    return { id, root, content, identity: `resource:${digest(JSON.stringify([id, root, content]))}` };
  }
  protected resourceRevision(id: string, identity: string, epoch: number): string {
    const settings = this.candidates.has(id) ? this.configuration(id) : {};
    return digest(JSON.stringify([identity, this.incarnation, epoch, settings]));
  }

  /** Synchronous source observations only: safe on the native guarded final commit line. */
  protected assertLoaded(loaded: Loaded): void {
    try {
      loaded.lease.signal.throwIfAborted();
      const inventory = this.inventory(loaded.source.root, loaded.piPackage, currentSourceInventory);
      if (inventory.digest !== loaded.source.digest || inventory.incarnation !== loaded.sourceIncarnation) throw new Error();
      if (loaded.installed) {
        if (this.options.privateAuthority && !loaded.registration) throw new Error();
        loaded.registration?.assertCurrent();
      }
      if (this.closed || !this.configCurrent(loaded)
        || this.options.setupState?.getForAuthority(loaded.source.plugin)
        || this.options.setupState?.revision() !== loaded.setupRevision
        || (loaded.installed && this.options.registry.snapshot().extension(loaded.extension.name) !== loaded.extension)) throw new Error();
    } catch {
      loaded.lease.abort();
      throw new Error("Plugin source is no longer current");
    }
  }
  protected publish(): void { for (const listener of this.listeners) { try { listener(); } catch { this.options.onDiagnostic?.("Plugin state listener failed"); } } }
}
