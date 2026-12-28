import { nativePluginMcpServers, nativePluginProviders, nativePluginSkills, nativeToolModelFilters, withNativePluginEventSourceRegistration, withPluginActionCardRegistration, withToolModelFilterRegistration } from "@promi/runtime/plugins";
import { timeAwarenessRequestHook } from "../../../prompts/time-awareness.js";
import type { PluginPublicationOptions } from "../../product-tools/platform-publication.js";
import { assertNativePublicationQuiescence, type NativePublicationQuiescence } from "../../product-tools/publication-quiescence-proof.js";
import { measurePerformance } from "../../../lifecycle/performance.js";
import { join } from "node:path";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { pluginPageChannelNameSchema, type ManagedPlugin } from "@promi/protocol";
import { defineExtension, defineTool, type Extension, type ToolExecutionApi, loadPiProviderPackage, mapNativePluginImports, withNativePluginChannelRegistration } from "@promi/runtime/plugins";
import { discoverAgentPlugins, readAgentPlugin, type DiscoveredAgentPlugin } from "../manifest.js";
import { PluginLifecycle } from "../lifecycle.js";
import { assertOutsideNativeTask } from "@promi/runtime";
import { PRODUCT_CONFIG_KEYS } from "../../../config/entries/index.js";
import { nativeCode, digest } from "../source.js";
import type { NativeContext, NativeCredentialFetchInit, NativePluginFactory, NativePluginHost, NativePluginSource, NativeJson } from "../contract.js";
import { PluginManagerAuthority } from "./authority.js";
import { AWAITING_CODE_APPROVAL, STARTING_PLUGIN_CODE } from "./constants.js";
import { isBrowserOnly, pluginSectionPrefix } from "./helpers.js";
import type { Candidate, Loaded } from "./types.js";

/** Discovery, activation and retirement of plugin sources behind the publication barrier. */
export abstract class PluginManagerPublication extends PluginManagerAuthority {
  protected browserSelection(id: string, root: string): Candidate | undefined {
    if (!this.paths.agentPluginRoots.includes(join(this.paths.managedPluginsDir, "active"))) return;
    const old = this.candidates.get(id);
    if (old && (old.bundled || !isBrowserOnly(old))) return;
    const plugin = readAgentPlugin(realpathSync(root), "Built by you", message => this.options.onDiagnostic?.(message));
    if (!plugin || plugin.definition.id !== id) return;
    const candidate = { plugin, ...nativeCode(plugin, { agentDir: this.paths.agentDir }), bundled: false };
    if (isBrowserOnly(candidate) && !this.plan(candidate).problem) return candidate;
  }

  protected enqueue(work: () => Promise<void>, lifecycleApply = false): Promise<void> {
    assertOutsideNativeTask("The plugin publication queue");
    if (this.options.mode === "disabled") return Promise.reject(new Error("Plugins are disabled in pluginless v1; no action was performed"));
    if (this.mutationReserved && !lifecycleApply) return Promise.reject(new Error("Local plugin lifecycle publication is in progress"));
    this.pendingMutations++; this.mutationEpoch++;
    const result = this.serial.then(() => { if (this.closed) throw new Error("Plugin host closed"); return work(); }).finally(() => { this.pendingMutations--; });
    this.serial = result.catch(() => {}); return result;
  }
  protected discover(): Map<string, Candidate> {
    const found = new Map<string, Candidate>();
    const diagnostic = (message: string) => this.options.onDiagnostic?.(message);
    // One unreadable record or copy withholds only the plugins it could affect; it never fails discovery.
    let managed: ManagedPlugin[] = [], recordProblem: string | undefined;
    if (this.paths.agentPluginRoots.includes(join(this.paths.managedPluginsDir, "active"))) {
      try { managed = new PluginLifecycle(this.paths, { owner: () => undefined, apply: async () => {}, problem: () => undefined }).inspect(); }
      catch {
        recordProblem = "Promi couldn't read its record of local plugins, so it can't check this plugin's saved data. It stays off until the record is repaired.";
        diagnostic("Local plugin record is unreadable; local plugins and plugins with saved data stay off");
      }
    }
    const add = (plugin: DiscoveredAgentPlugin, bundled: boolean, withheld?: string) => {
      if (found.has(plugin.definition.id) || (!bundled && /^(?:promi|pi)(?:[.:-]|$)/u.test(plugin.definition.id))) {
        diagnostic(`Plugin ${plugin.definition.id} skipped: name is protected or already owned`); return;
      }
      let code: ReturnType<typeof nativeCode>;
      try { code = nativeCode(plugin, { agentDir: this.paths.agentDir }); }
      catch { code = { problem: "This plugin's manifest couldn't be read; no code or resources activated" }; }
      const record = managed.find(r => r.plugin === plugin.definition.id);
      const fence = record?.data?.version ?? 0;
      const needsIngress = plugin.composerActions.length || plugin.speechOutputs.length || plugin.computerProviders?.length;
      const ingressProblem = needsIngress && (!this.options.hostActionIngressReady || !this.options.hostTaskKinds?.length) ? "This plugin can't run in this version of Promi yet." : undefined;
      const unknownData = recordProblem && (plugin.definition.source === "Built by you" || plugin.dataVersion !== undefined) ? recordProblem : undefined;
      const problem = withheld ?? unknownData ?? (fence > (plugin.dataVersion ?? 0) ? `Plugin data version ${fence} is newer than this code (${plugin.dataVersion ?? 0}); no activation` : code.problem ?? ingressProblem);
      found.set(plugin.definition.id, { plugin, ...code, ...(problem ? { problem } : {}), bundled });
    };
    for (const builtIn of this.options.builtIns ?? []) {
      let plugin: DiscoveredAgentPlugin | undefined;
      try { plugin = readAgentPlugin(realpathSync(builtIn.root), builtIn.source ?? "Optional", diagnostic, { builtIn: true }); } catch { plugin = undefined; }
      if (!plugin) { diagnostic(`Bundled plugin folder ${builtIn.root} is invalid and was skipped`); continue; }
      const id = plugin.definition.id, record = managed.find(r => r.plugin === id);
      if (builtIn.preserveManagedLocal && recordProblem) add(plugin, true, recordProblem);
      else if (builtIn.preserveManagedLocal && record?.enabled && record.current) {
        // Never switch implicitly to the bundled copy while a local copy owns this plugin's data.
        let local: DiscoveredAgentPlugin | undefined;
        try { local = readAgentPlugin(realpathSync(join(this.paths.managedPluginsDir, id, ".copies", record.current.id)), "Built by you", diagnostic); } catch { local = undefined; }
        if (!local || local.definition.id !== id) {
          diagnostic(`${id}: local copy is unreadable; left off instead of switching to the bundled copy`);
          add(plugin, true, "Your local copy of this plugin can't be read. Promi left it off instead of switching to the bundled copy.");
        } else add({ ...local, definition: { ...local.definition, activation: "automatic" } }, false);
      } else add(plugin, true);
      const selected = found.get(id);
      if (selected && builtIn.preserveManagedLocal && record?.current) selected.retainedRoot = join(this.paths.managedPluginsDir, id, ".copies", record.current.id);
    }
    try {
      for (const plugin of discoverAgentPlugins(this.paths.agentPluginRoots, { onDiagnostic: diagnostic, rootSources: { [join(this.paths.managedPluginsDir, "active")]: "Built by you" } })) add(plugin, false);
    } catch { diagnostic("Plugin folders couldn't be read; only bundled plugins are available"); }
    return found;
  }

  /** `retainUnchanged` keeps every source whose code, manifest, settings and setup are unchanged
   * (Settings, local copies and ordinary resource refresh). Recovery forces a fresh load. */
  protected async reconcile(publicationOptions?: PluginPublicationOptions, retainUnchanged = false): Promise<void> {
    if (this.options.mode === "disabled") throw new Error("Plugin discovery is disabled in pluginless v1");
    // Discovery/import never installs a package, touches plugin data or changes an executing registry.
    const next = this.discover();
    await this.options.withIdleRebind(async quiescence => {
      const assertPublication = () => {
        if (quiescence) {
          const runtime = this.options.publicationRuntime;
          if (!runtime || runtime.engine !== this.harness) throw new Error("Original plugin publication runtime missing");
          assertNativePublicationQuiescence(quiescence, runtime);
        }
      };
      assertPublication();
      const configRevisionAtStart = this.config.snapshot().revisions[PRODUCT_CONFIG_KEYS.plugins];
      this.turns.clear();
      this.hostGrants.clear();
      const kept = new Map<string, Loaded>(retainUnchanged ? [...this.loaded].filter(([id, old]) => this.retainable(id, old, next.get(id))) : []);
      const keptResources = new Map<string, NativePluginSource>(retainUnchanged ? [...this.resourceSources].filter(([id, source]) => this.retainableResource(id, source, next.get(id))) : []);
      for (const old of this.loaded.values()) {
        if (kept.get(old.source.plugin) === old) continue;
        assertPublication(); await this.retire(old, quiescence); assertPublication();
      }
      for (const [id, old] of kept) {
        try { this.assertLoaded(old); }
        catch { kept.delete(id); assertPublication(); await this.retire(old, quiescence); assertPublication(); }
      }
      this.loaded = kept; this.resourceSources = keptResources; this.failures.clear(); this.candidates = next;
      for (const [id, c] of next) {
        if (kept.has(id) || keptResources.has(id)) continue;
        const plan = this.plan(c);
        if (!plan.eligible) continue;
        if (!c.declaration) {
          try {
            // Resource-only source incarnations fence remembered page authority too; no import.
            this.resourceSources.set(id, this.describeResourceSource(c.plugin));
          } catch { this.failures.set(id, "Plugin resource source unavailable"); }
          continue;
        }
        let loaded: Loaded | undefined;
        try {
          const { root, digest: content, identity, incarnation } = this.nativeIdentity(c);
          const previous = this.rootDigests.get(root);
          if (previous !== undefined && previous !== content) throw new Error("Native source root changed in place. Prepare a new immutable copy; helper modules cannot be hot-swapped safely.");
          this.rootDigests.set(root, content);
          const epoch = ++this.epoch, settings = this.configuration(id);
          const source = Object.freeze({ plugin: id, root, digest: content, identity, epoch, revision: digest(JSON.stringify([identity, this.incarnation, epoch, settings])) });
          // Pin BEFORE consent: settings equality cannot detect config A -> B -> A.
          const configRevision = this.config.snapshot().revisions[PRODUCT_CONFIG_KEYS.plugins];
          if (!Number.isSafeInteger(configRevision)) throw new Error("Plugin config revision unavailable");
          if (this.options.privateAuthority && !this.options.registry.capture) throw new Error("Native registry incarnation lease is required for private publication");
          loaded = { source, extension: defineExtension({ name: `plugin.${id}` }), hostTools: new Set(c.declaration.hostTools ?? []), settings, configRevision: configRevision!, configSlice: this.configSlice(id), sourceIncarnation: incarnation, setupRevision: this.options.setupState?.revision(), lease: new AbortController(), installed: false, piPackage: c.piPackage, cleanups: [] };
          const scoped = loaded;
          const assertCurrent = () => this.assertLoaded(scoped);
          // Observe every write, so unrelated writes are rebaselined one at a time.
          scoped.cleanups.push(this.config.subscribe(() => { try { assertCurrent(); } catch { /* assertLoaded aborted the lease. */ } }));
          assertPublication();
          let commitConsent: (() => void) | undefined;
          const toggle = this.pendingToggleConsent.get(id);
          if (toggle?.root === root && toggle.digest === content) commitConsent = () => {
            toggle.commit(); this.pendingToggleConsent.delete(id);
          };
          if (toggle && !commitConsent) this.pendingToggleConsent.delete(id);
          const consented = plan.exempt || Boolean(commitConsent) || await this.options.consent?.(source, commit => { commitConsent = commit; }); assertPublication();
          if (!consented) throw new Error(AWAITING_CODE_APPROVAL);
          const afterConsent = this.inventory(root, scoped.piPackage);
          if (afterConsent.digest !== content || afterConsent.incarnation !== scoped.sourceIncarnation) throw new Error("Source changed while activation consent was pending");
          assertCurrent();
          // Fence retained data BEFORE even importing trusted Node code (imports can have effects).
          if (c.bundled && c.plugin.dataVersion !== undefined) PluginLifecycle.noteBuiltInData(this.paths, id, c.plugin.dataVersion, c.plugin.version);
          // Unique entry URL gives fresh factory state for every incarnation, including A → B → A.
          const url = pathToFileURL(join(root, c.declaration.entry)); url.searchParams.set("promi_epoch", String(epoch));
          assertCurrent();
          const piPackage = c.piPackage;
          // Lets the entry import `@promi/runtime/*` by name, so a plugin needs no install-specific paths.
          if (!piPackage) scoped.cleanups.push(mapNativePluginImports(root));
          assertPublication(); const module: { default?: NativePluginFactory } = piPackage
            ? { default: async (pluginHost: NativePluginHost) => { await loadPiProviderPackage(pluginHost, piPackage); return defineExtension({ name: `plugin.${id}` }); } }
            : await import(url.href);
          assertPublication(); assertCurrent();
          if (typeof module.default !== "function") throw new Error("Native entry must default-export a native extension factory");
          const factory = module.default;
          await this.bindSettings(scoped, c, factory, assertPublication);
          scoped.extension = this.registration(id, scoped.handlers!);
          assertCurrent();
          assertPublication(); this.options.registry.install(scoped.extension); scoped.installed = true; assertPublication();
          scoped.registration = this.options.registry.capture?.(scoped.extension);
          assertCurrent();
          commitConsent?.();
          this.loaded.set(id, scoped);
        } catch (error) {
          if (loaded) await this.retire(loaded, quiescence);
          assertPublication();
          // Import errors may contain auth-bearing paths/responses; don't publish raw exception text.
          const safe = error instanceof Error && /^(Native source root changed|Native code activation requires|Native code loads once|Native entry must|Source changed|Plugin extension|Plugin tool|Plugin section|Host-only)/u.test(error.message) ? error.message : "Native plugin activation failed; code and resources withheld";
          this.failures.set(id, safe); this.options.onDiagnostic?.(`${id}: ${safe}`);
        }
      }
      assertPublication();
      if (this.config.snapshot().revisions[PRODUCT_CONFIG_KEYS.plugins] === configRevisionAtStart) {
        this.reloadNeeded.clear();
        this.applyErrors.clear();
      } else {
        for (const id of [...this.reloadNeeded]) {
          const candidate = this.candidates.get(id);
          const actualLoaded = this.loaded.has(id) || this.resourceSources.has(id);
          if (!candidate || this.plan(candidate).wanted === actualLoaded) {
            this.reloadNeeded.delete(id);
            this.applyErrors.delete(id);
          }
        }
      }
      this.publish(); assertPublication();
    }, publicationOptions);
  }
  /** Keep the secured registration (and therefore the permission guard) fixed.
   * A stale registry snapshot can never dispatch into a later installation. */
  private registration(id: string, handlers: Extension): Extension {
    const selected = () => {
      const loaded = this.loaded.get(id);
      if (!loaded || loaded.extension !== installed) throw new Error("Plugin registration expired");
      this.assertLoaded(loaded);
      return loaded;
    };
    const installed: Extension = defineExtension({
      name: handlers.name, hooks: handlers.hooks,
      tools: handlers.tools?.map((tool, index) => this.options.secure(defineTool({
        ...tool, execute: async (args, api, ctx) => {
          const loaded = selected();
          const turn = this.turns.get(api.conversationId);
          if (turn && turn.revisions.get(id) !== loaded.source.revision) {
            throw new Error("Plugin settings changed. Use this tool on the next turn.");
          }
          const handler = loaded.handlers?.tools?.[index];
          if (!handler || handler.name !== tool.name) throw new Error("Plugin tool unavailable");
          return handler.execute(args, api, ctx);
        },
      }))),
      sections: handlers.sections?.map((section, index) => ({
        ...section, render: async (input, ctx) => {
          const turn = this.turns.get(input.conversationId);
          const loaded = this.loaded.get(id);
          if (loaded?.extension !== installed || !this.plan(this.candidate(id)).wanted) return;
          if (turn && turn.revisions.get(id) !== loaded.source.revision) {
            this.assertLoaded(loaded);
            return turn.sections.get(section.key);
          }
          const handler = selected().handlers?.sections?.[index];
          if (!handler || handler.key !== section.key) return;
          const text = await handler.render(input, ctx);
          if (text === undefined) turn?.sections.delete(section.key);
          else turn?.sections.set(section.key, text);
          return text;
        },
      })),
    });
    return installed;
  }

  /** No new imports, registry edits or shared resource changes on this lane.
   * A factory with shared lifetime (providers, skills, host ingress, etc.)
   * must use ordinary publication, as must any change in callable shape. */
  protected canRebindSettings(c: Candidate, loaded: Loaded, toggling = false): boolean {
    const p = c.plugin;
    return !!this.options.withSettingsAdmission && !!loaded.registration && !!loaded.factory
      && !!loaded.host && !!loaded.handlers && !loaded.handlers.hooks?.length
      && !c.problem && !c.piPackage && !c.declaration?.providers?.length && !loaded.hostTools.size
      && !p.hasMcpServers && !p.contributions.length && !p.messageComponents.length
      && !nativePluginSkills(loaded.source).size && !nativePluginMcpServers(loaded.source).size
      && !nativePluginProviders(loaded.source).size
      && (!toggling || (!p.skillPaths.length && !nativeToolModelFilters(loaded.host).size))
      && !loaded.handlers.tools?.some(tool => tool.prepareArguments)
      && (c.bundled || !loaded.hasPluginCleanup);
  }

  protected async rebindSettings(c: Candidate, old: Loaded): Promise<boolean> {
    const { plugin: id, root, digest: content, identity } = old.source;
    const current = this.nativeIdentity(c);
    const registration = old.registration;
    if (current.identity !== identity || current.incarnation !== old.sourceIncarnation
      || !old.host || !old.factory || !registration || !old.handlers || old.setupRevision !== this.options.setupState?.revision()) return false;
    const configRevision = this.config.snapshot().revisions[PRODUCT_CONFIG_KEYS.plugins];
    if (configRevision === undefined || !Number.isSafeInteger(configRevision)) throw new Error("Plugin config revision unavailable");
    const epoch = ++this.epoch, settings = this.configuration(id);
    const source = Object.freeze({ plugin: id, root, digest: content, identity, epoch, revision: digest(JSON.stringify([identity, this.incarnation, epoch, settings])) });
    const next: Loaded = { source, extension: old.extension, hostTools: old.hostTools, settings, configRevision,
      configSlice: this.configSlice(id), sourceIncarnation: old.sourceIncarnation, setupRevision: old.setupRevision,
      lease: new AbortController(), installed: false, registration, cleanups: [] };
    const check = () => {
      if (this.loaded.get(id) !== old || this.candidates.get(id) !== c || !this.plan(c).eligible) throw new Error("Selection changed");
      registration.assertCurrent();
      this.assertLoaded(next);
    };
    const toggle = this.pendingToggleConsent.get(id);
    const approved = toggle?.root === root && toggle.digest === content;
    let saveConsent: (() => void) | undefined;
    try {
      next.cleanups.push(this.config.subscribe(() => { try { this.assertLoaded(next); } catch { /* revoked */ } }));
      check();
      if (!this.plan(c).exempt && !approved && !(await this.options.consent?.(source, save => { saveConsent = save; }))) return false;
      check();
      next.cleanups.push(mapNativePluginImports(root));
      await this.bindSettings(next, c, old.factory, check, old.extension);
      const shape = (extension: Extension) => ({
        tools: extension.tools?.map(({ execute, ...entry }) => entry),
        sections: extension.sections?.map(({ render, ...entry }) => entry),
      });
      if (!next.host || !next.handlers || !this.canRebindSettings(c, next)
        || !isDeepStrictEqual(nativeToolModelFilters(old.host), nativeToolModelFilters(next.host))
        || !isDeepStrictEqual(shape(old.handlers), shape(next.handlers))) return false;
      check();
      if (approved) { toggle.commit(); this.pendingToggleConsent.delete(id); }
      else saveConsent?.();
      check();
      next.installed = true;
      this.loaded.set(id, next);
      old.installed = false;
      await this.retire(old);
      return true;
    } finally {
      if (!next.installed) await this.retire(next);
    }
  }

  private async bindSettings(scoped: Loaded, c: Candidate, factory: NativePluginFactory, assertPublication: () => void, previous?: Extension) {
    const { source, settings } = scoped, { plugin: id, root, digest: content } = source;
    const assertCurrent = () => this.assertLoaded(scoped);
    // Authentication is execute-only; the captured publication proof has owner lifetime.
    const invocations = new WeakMap<object, { context: NativeContext; taskId: ToolExecutionApi["taskId"]; conversationId: ToolExecutionApi["conversationId"]; callId: string; check: () => void }>();
    const host: NativePluginHost = Object.freeze({ source, info: Object.freeze({ host: "promi" as const, nativeContract: 1 as const, sectionPrefix: pluginSectionPrefix(id) }),
      settings: () => { assertCurrent(); return settings; },
      onDispose: (cleanup: () => void | Promise<void>) => { assertCurrent(); scoped.hasPluginCleanup = true; scoped.cleanups.push(cleanup); },
      call: async (api: ToolExecutionApi, operation: string, request: NativeJson, ctx: NativeContext) => {
        const invocation = invocations.get(api);
        if (!invocation) throw new Error("Host service requires an active source-owned tool invocation");
        // Never consult the execute-entry WeakMap from a retained final-publication fence.
        // Conversely, a retained proof never admits another host.call after execute.
        const check = () => { invocation.check(); ctx.abortSignal?.throwIfAborted(); };
        check();
        const service = Object.hasOwn(this.options.services ?? {}, operation) ? this.options.services?.[operation] : undefined;
        if (!service) throw new Error("Unsupported private host operation");
        const result = await service(Object.freeze({ source, taskId: invocation.taskId, conversationId: invocation.conversationId, callId: invocation.callId, assertCurrent: check }), request, invocation.context);
        check(); return result;
      },
      credentialFetch: async (api: ToolExecutionApi, input: string | URL | Request, init: NativeCredentialFetchInit | undefined, ctx: NativeContext) => {
        const invocation = invocations.get(api);
        if (!invocation) throw new Error("Keyed requests require an active source-owned tool invocation");
        const check = () => { invocation.check(); ctx.abortSignal?.throwIfAborted(); };
        check();
        const fetchWithKey = this.options.credentialFetch;
        if (!fetchWithKey) throw new Error("Keyed requests are unavailable");
        const response = await fetchWithKey(Object.freeze({ source, taskId: invocation.taskId, conversationId: invocation.conversationId, callId: invocation.callId, assertCurrent: check }), input, init, invocation.context);
        check(); return response;
      },
    });
    scoped.host = host;
    assertPublication();
    const extension = await measurePerformance("plugin.factory", async () =>
      withNativePluginChannelRegistration(host, name => pluginPageChannelNameSchema.safeParse(name).success, () =>
        withPluginActionCardRegistration(host, () =>
          withToolModelFilterRegistration(host, () =>
            withNativePluginEventSourceRegistration(host, () => factory(host))))));
    assertPublication(); assertCurrent();
    if (this.inventory(root, scoped.piPackage).digest !== content) throw new Error("Source changed during activation");
    this.validateExtension(id, extension, scoped.hostTools, previous);
    const manager = this;
    const tools = (extension.tools ?? []).map(tool => defineTool({
      ...tool, async execute(args, api, ctx) {
        assertCurrent(); ctx.abortSignal?.throwIfAborted();
        if (!(await manager.toolAuthority({ name: tool.name }, api.taskId, ctx, api.conversationId)).allowed) throw new Error("Plugin tool authority denied");
        // api and Models are the genuine execute objects, never reconstructed from IDs.
        const retained = manager.retainLoaded(scoped, api.taskId, ctx, api.models);
        const check = () => { assertCurrent(); ctx.abortSignal?.throwIfAborted(); retained?.assertCurrent(); };
        invocations.set(api, { context: ctx, taskId: api.taskId, conversationId: api.conversationId, callId: api.callId, check });
        try { const result = await tool.execute(args, api, ctx); assertCurrent(); ctx.abortSignal?.throwIfAborted(); return result; }
        finally { invocations.delete(api); }
      },
    }));
    // Message transforms remain host-owned. No plugin-supplied hooks are accepted.
    scoped.handlers = defineExtension({ name: extension.name, tools,
      ...(id === "time-awareness" && c.bundled ? { hooks: [timeAwarenessRequestHook(assertCurrent)] } : {}),
      sections: extension.sections?.map(s => ({ ...s, render: async (input, ctx) => { assertCurrent(); const value = await s.render(input, ctx); assertCurrent(); return value; } })) });
    scoped.factory = factory;
  }

  protected validateExtension(id: string, extension: Extension, hostTools: ReadonlySet<string>, previous?: Extension): void {
    if (extension.name !== `plugin.${id}` || extension.hooks?.length || extension.wraps?.length || extension.tasks?.length) throw new Error("Plugin extension must use its source name; hooks, wraps and task definitions require a separately reviewed host contract");
    const occupied = this.options.registry.snapshot();
    if (occupied.extension(extension.name) !== previous) throw new Error("Plugin extension name is already owned");
    const protectedTools = new Set(["bash", "read", "write", "edit", "codemode", "tool_search", "search_tools", "read_tools", "call_tools", ...(this.options.protectedToolNames ?? [])]);
    const tools = new Set<string>();
    for (const tool of extension.tools ?? []) {
      if (!/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/u.test(tool.name) || /^(?:promi|pi)[.:-]/u.test(tool.name) || protectedTools.has(tool.name) || tools.has(tool.name) || occupied.tools().some(x => x.extension !== previous && x.tool.name === tool.name)) throw new Error(`Plugin tool name is protected or duplicated: ${tool.name}`);
      if (hostTools.has(tool.name) && (tool.callers?.length !== 1 || tool.callers[0] !== "tools")) throw new Error("Host-only tools must declare callers: ['tools']");
      tools.add(tool.name);
    }
    for (const name of hostTools) if (!tools.has(name)) throw new Error("Host-only contribution names a tool not owned by its source");
    for (const contribution of [...this.candidate(id).plugin.composerActions, ...this.candidate(id).plugin.speechOutputs, ...(this.candidate(id).plugin.computerProviders ?? [])]) {
      if (!hostTools.has(contribution.tool)) throw new Error("Host-only UI contributions must name this source's declared hostTools");
    }
    const sections = new Set<string>();
    for (const s of extension.sections ?? []) {
      if (!/^[a-z][a-z0-9_-]*$/u.test(s.key) || !s.key.startsWith(pluginSectionPrefix(id)) || sections.has(s.key) || occupied.sections().some(x => x.extension !== previous && x.section.key === s.key)) throw new Error("Plugin section must be unique and source-namespaced");
      sections.add(s.key);
    }
  }
  /** Keep a loaded source only when everything it was activated from is unchanged, verified by a full source hash. */
  protected retainable(id: string, old: Loaded, c: Candidate | undefined): boolean {
    const previous = this.candidates.get(id);
    try {
      if (!c?.declaration || !previous || !this.plan(c).eligible) return false;
      if (c.bundled !== previous.bundled || c.piPackage !== previous.piPackage || c.retainedRoot !== previous.retainedRoot
        || !isDeepStrictEqual(c.declaration, previous.declaration) || realpathSync(c.plugin.root) !== old.source.root) return false;
      const inventory = this.inventory(old.source.root, old.piPackage);
      if (inventory.digest !== old.source.digest || inventory.incarnation !== old.sourceIncarnation) return false;
      this.assertLoaded(old);
      return isDeepStrictEqual(old.settings, this.configuration(id));
    } catch { return false; }
  }
  protected retainableResource(id: string, source: NativePluginSource, c: Candidate | undefined): boolean {
    try {
      if (!c || c.declaration || !this.candidates.has(id) || !this.plan(c).eligible) return false;
      return this.resourceIdentity(c.plugin).identity === source.identity && this.resourceRevision(id, source.identity, source.epoch) === source.revision;
    } catch { return false; }
  }
  protected async retire(loaded: Loaded, quiescence?: NativePublicationQuiescence): Promise<void> {
    const check = () => {
      if (quiescence) {
        const runtime = this.options.publicationRuntime;
        if (!runtime || runtime.engine !== this.harness) throw new Error("Original plugin publication runtime missing");
        assertNativePublicationQuiescence(quiescence, runtime);
      }
    };
    check();
    loaded.lease.abort();
    // The same extension object can have been reinstalled under a different lease.
    if (loaded.installed && !loaded.registration?.signal.aborted && this.options.registry.snapshot().extension(loaded.extension.name) === loaded.extension) {
      this.options.registry.uninstall(loaded.extension);
    }
    let publicationFailure: unknown;
    for (const cleanup of loaded.cleanups.splice(0).reverse()) {
      try { check(); } catch (error) { publicationFailure ??= error; }
      try { await measurePerformance("plugin.cleanup", async () => cleanup()); } catch { this.options.onDiagnostic?.("Native plugin cleanup failed"); }
      try { check(); } catch (error) { publicationFailure ??= error; }
    }
    if (publicationFailure) throw publicationFailure;
  }
  /** Passive INITIAL inventory only. No import, registry publication, resource authority,
   * data allocation or inferred approval. It is safe with saved future tasks because it
   * grants them nothing. Explicit Reload still uses the ordinary global publication. */
  discoverForApproval(): void {
    if (this.options.mode === "disabled" || this.closed || this.loaded.size || this.resourceSources.size || this.pendingMutations || this.mutationReserved || this.candidates.size) throw new Error("Initial native inventory unavailable");
    this.candidates = this.discover();
    for (const id of this.candidates.keys()) this.failures.set(id, STARTING_PLUGIN_CODE);
    this.publish();
  }
  /** Replace the initial "starting" placeholder when startup publication fails so Settings never hangs on it. */
  failStartup(message: string): void {
    let changed = false;
    for (const [id, reason] of this.failures) {
      if (reason === STARTING_PLUGIN_CODE) { this.failures.set(id, message); changed = true; }
    }
    if (changed) this.publish();
  }
}
