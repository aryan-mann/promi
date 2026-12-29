import { join } from "node:path";
import { parseVaultReference, resolveCredentialField, validateMessageComponentTemplates, describeMessageUiComponents, MESSAGE_UI_LIMITS, MESSAGE_UI_VERSION, MESSAGE_UI_ELEMENTS, MESSAGE_UI_CLASSES, messageUiRegistrySchema, type MessageComponent } from "@promi/protocol";
import { type AgentChange, type Extension, type NativeEventSource, type NativeToolModelFilter, type ToolRegistration, nativePluginChannels, nativePluginEventSources, nativeToolModelFilters } from "@promi/runtime/plugins";
import { readContributionEntry, readPluginStylesheet, contributionGeneration, messageUiDigest, type DiscoveredAgentPlugin } from "../manifest.js";
import { digest } from "../source.js";
import { pluginCredentialSlot } from "../../../vault/plugin-consumer.js";
import type { NativePluginSource } from "../contract.js";
import type { Loaded } from "./types.js";
import { PluginManagerMutations } from "./mutations.js";

/**
 * Product resource/code-load boundary. No package installation, Coding Agent, scheduler, profile
 * copying or raw secret resolver. Plugin model providers are synchronized by native-plugin-providers.ts. Native modules use the actual 1.5 SDK cohort.
 */
export class NativePluginManager extends PluginManagerMutations {
  /** Pi owns installed execution and order. Promi owns source leases and host-only
   * restrictions. Join by exact extension object, never just a matching name. */
  private registrations(): Loaded[] {
    const owners = new Map([...this.loaded.values()].map(loaded => [loaded.extension, loaded]));
    return this.options.registry.snapshot().installed().flatMap(extension => {
      const owner = owners.get(extension);
      return owner && this.current(owner.source.plugin)?.native === owner ? [owner] : [];
    });
  }
  nativePublications(): readonly { source: NativePluginSource; extension: Extension }[] {
    return this.registrations().map(({ source, extension }) => ({ source, extension }));
  }
  nativeContributions(): readonly Extension[] { return this.registrations().map(l => l.extension); }

  /** Both the callable selection and prompt tiers must exclude host-only and revoked
   * registrations, even while the old extension is waiting for an idle rebind. */
  private toolSelection() {
    // An old selection may outlive uninstallation. Keep classifying its names as
    // plugin-owned, but only allow tools in Pi's exact live registration.
    const managed = new Set([...this.loaded.values()].map(l => l.extension.name));
    const hidden = new Set([...this.loaded.values()].flatMap(l => (l.extension.tools ?? []).map(t => t.name)));
    const active = new Map(this.registrations().map(l => [l.extension, l]));
    const ordinary = new Set<string>();
    for (const { extension, tool } of this.options.registry.snapshot().tools()) {
      if (!managed.has(extension.name)) continue;
      const owner = active.get(extension);
      if (owner && !owner.hostTools.has(tool.name)) {
        ordinary.add(tool.name);
        hidden.delete(tool.name);
      } else hidden.add(tool.name);
    }
    return { ordinary, hidden };
  }
  agentChange(tools: readonly ToolRegistration[], modelTools: readonly ToolRegistration[]): AgentChange {
    const { hidden } = this.toolSelection();
    return { tools: tools.filter(t => !hidden.has(t.name)), modelTools: modelTools.filter(t => !hidden.has(t.name)) };
  }
  /** Tool names owned by managed plugins that must stay hidden from ordinary chat calls. */
  hostToolNames(): readonly string[] { return [...this.toolSelection().hidden]; }
  toolExposure(): { direct: string[]; pinned: string[] } {
    const { ordinary: actual } = this.toolSelection(), enabled = this.enabled();
    const direct = new Set(enabled.flatMap(p => p.definition.tools?.direct ?? []).filter(n => actual.has(n)));
    return { direct: [...direct], pinned: [...new Set(enabled.flatMap(p => p.definition.tools?.pinned ?? []).filter(n => actual.has(n) && !direct.has(n)))] };
  }
  toolReplacements(): readonly { preferred: string; fallback: string }[] {
    return this.enabled().flatMap(p => Object.entries(p.definition.tools?.replaces ?? {}).map(([preferred, fallback]) => ({ preferred, fallback })));
  }

  private enabled(): DiscoveredAgentPlugin[] { return this.enabledPlugins().map(p => p.plugin); }
  private offered<T extends { readonly enabledBy?: string }>(id: string, entries: readonly T[]): T[] { return entries.filter(e => e.enabledBy === undefined || this.configuration(id)[e.enabledBy] === true); }
  agentPluginSkillPaths(): readonly string[] {
    if (this.closed || this.mode === "disabled") return [];
    return [...this.enabled().flatMap(p => p.skillPaths), ...(this.options.extraSkillPaths?.() ?? [])];
  }
  /** Enabled plugins with their current source (native or resource-only), for host resource bindings. */
  enabledPlugins(): ReadonlyArray<{ readonly id: string; readonly plugin: DiscoveredAgentPlugin; readonly source: NativePluginSource }> {
    return [...this.candidates].flatMap(([id, { plugin }]) => {
      const source = this.activeSource(id);
      return source ? [{ id, plugin, source }] : [];
    });
  }
  contributions() {
    const pages = this.enabled().flatMap(p => this.offered(p.definition.id, p.contributions)
      .map(({ entryPath: _entry, permissions: _permission, enabledBy: _gate, ...c }) => ({ ...c, plugin: p.definition.id })));
    const owners = new Map<string, typeof pages[number] | null>();
    for (const page of pages) {
      if (page.kind !== "threadPanel" || !page.references) continue;
      // A third-party manifest cannot claim links in old messages just by defaulting itself on.
      if (this.origin(page.plugin) !== "built-in" && this.plan(this.candidate(page.plugin)).preference !== "enabled") continue;
      const { scheme } = page.references;
      owners.set(scheme, owners.has(scheme) ? null : page);
    }
    // Strip untrusted or ambiguous claims only from the projection. Keep the panels themselves.
    for (const page of pages) {
      if (page.kind === "threadPanel" && page.references && owners.get(page.references.scheme) !== page) delete page.references;
    }
    return pages;
  }
  composerActions() { return this.enabled().flatMap(p => this.offered(p.definition.id, p.composerActions).map(({ enabledBy: _gate, ...c }) => ({ ...c, plugin: p.definition.id, pluginName: p.definition.name, packageSource: this.packageSource(p.definition.id) }))); }
  speechOutputs(includeSetupOffers = false) {
    return this.enabled().flatMap(p => p.speechOutputs.flatMap(({ enabledBy, setup, ...c }) => {
      const saved = enabledBy ? this.config.snapshot().value.plugins.configurations[p.definition.id]?.[enabledBy] : undefined;
      const property = enabledBy ? p.definition.configuration?.schema.properties[enabledBy] : undefined;
      // A setup contribution can recommend local speech by default, but a default isn't consent
      // to start its worker or download anything. Only the saved choice enables synthesis.
      const enabled = enabledBy === undefined || (setup ? saved === true : this.configuration(p.definition.id)[enabledBy] === true);
      const offer = !enabled && includeSetupOffers && setup && enabledBy && property && saved === undefined ? { ...setup, setting: enabledBy, settingTitle: property.title, ...(property.hidden ? { settingHidden: true } : {}) } : undefined;
      return enabled || offer ? [{ ...c, plugin: p.definition.id, pluginName: p.definition.name, packageSource: this.packageSource(p.definition.id), ...(offer ? { setup: offer } : {}) }] : [];
    }));
  }
  computerProviders() {
    return this.enabled().flatMap(p => {
      const source = this.current(p.definition.id)?.native?.source;
      if (!source) return []; // A resource-only discovery cannot advertise executable computer authority.
      return this.offered(p.definition.id, p.computerProviders ?? []).map(({ kind: _kind, enabledBy: _gate, tool, ...publicMetadata }) => ({
        public: { ...publicMetadata, plugin: p.definition.id, generation: source.revision }, tool,
        packageSource: source.identity, pluginName: p.definition.name, label: p.definition.name,
      }));
    });
  }
  messageUiRegistry() {
    const components: MessageComponent[] = [];
    for (const p of this.enabled().sort((a, b) => a.definition.id.localeCompare(b.definition.id))) {
      const selected = this.offered(p.definition.id, p.messageComponents).map(c => c.component);
      try {
        validateMessageComponentTemplates(selected);
        const next = [...components, ...selected];
        if (next.length > 200 || Buffer.byteLength(JSON.stringify(next)) > MESSAGE_UI_LIMITS.registryBytes - 256 || Buffer.byteLength(describeMessageUiComponents(next)) > MESSAGE_UI_LIMITS.guideBytes) throw new Error("Message component bounds exceeded");
        components.push(...selected);
      } catch { this.options.onDiagnostic?.(`${p.definition.id}: message components withheld after filtering/limits`); }
    }
    components.sort((a, b) => a.name.localeCompare(b.name));
    return messageUiRegistrySchema.parse({ revision: messageUiDigest({ version: MESSAGE_UI_VERSION, elements: MESSAGE_UI_ELEMENTS, classes: MESSAGE_UI_CLASSES, components }), components });
  }
  stylesheets() { return this.enabled().flatMap(p => p.stylesheet ? [{ plugin: p.definition.id, generation: p.stylesheet.generation }] : []); }
  stylesheetEntry(id: string) {
    const p = this.enabled().find(p => p.definition.id === id);
    if (!p?.stylesheet) throw new Error("No enabled stylesheet");
    const css = readPluginStylesheet(p.root, p.stylesheet.path); if (typeof css !== "string") throw new Error("Stylesheet unavailable");
    return { plugin: id, css, generation: contributionGeneration(Buffer.from(css)) };
  }
  private page(plugin: string, id: string) {
    const p = this.candidates.get(plugin)?.plugin, c = p && this.isEnabled(plugin) && this.offered(plugin, p.contributions).find(c => c.id === id);
    if (!p || !c) throw new Error("No enabled page contribution"); return { p, c };
  }
  private pageContent(root: string, path: string): Buffer {
    const content = readContributionEntry(root, path);
    if (!Buffer.isBuffer(content)) throw new Error("Page unavailable");
    return content;
  }
  contributionEntry(plugin: string, id: string) {
    const { p, c } = this.page(plugin, id), content = this.pageContent(p.root, c.entryPath);
    return { plugin, id, html: content.toString("utf8"), generation: contributionGeneration(content) };
  }
  pageSource(plugin: string, id: string) {
    const { p, c } = this.page(plugin, id), html = this.pageContent(p.root, c.entryPath).toString("utf8");
    const manifest = readContributionEntry(p.root, join(p.root, "plugin.json")); if (!Buffer.isBuffer(manifest)) throw new Error("Manifest unavailable");
    const source = this.source(plugin);
    const fingerprint = digest(JSON.stringify({ source: source?.identity ?? p.root, revision: source?.revision ?? "unavailable", manifest: manifest.toString("base64"), contribution: c, html }));
    return { permission: { plugin, id, title: c.title, source: source?.identity ?? p.root, fingerprint, permissions: c.permissions }, html };
  }
  pagePermission(plugin: string, id: string) { return this.pageSource(plugin, id).permission; }
  /** Only an active declaration on this page and the exact installed native host can supply a handler. */
  pageChannel(plugin: string, id: string, name: string) {
    const { c } = this.page(plugin, id), loaded = this.current(plugin)?.native;
    const declaration = c.permissions.capabilities.includes("channels") && c.permissions.channels?.find(channel => channel.name === name);
    if (!declaration || !loaded?.host) throw new Error("Plugin page channel unavailable");
    const channel = nativePluginChannels(loaded.host).find(channel => channel.name === name);
    if (!channel) throw new Error("Plugin page channel unavailable");
    return { direction: declaration.direction, open: channel.open, revision: loaded.source.revision, signal: loaded.lease.signal };
  }
  /** Snapshot only live owners; re-resolve before accepting a poll across a publication. */
  eventSources(): ReadonlyMap<string, { source: NativePluginSource; definition: NativeEventSource }> {
    const sources = new Map<string, { source: NativePluginSource; definition: NativeEventSource }>();
    for (const { host, source } of this.registrations()) {
      if (!host) continue;
      for (const definition of nativePluginEventSources(host)) {
        sources.set(`${source.plugin}.${definition.name}`, { source, definition });
      }
    }
    return sources;
  }
  /** Model filters that active plugins registered for their OWN installed tools, by tool name. */
  toolModelFilters(): ReadonlyMap<string, NativeToolModelFilter> {
    const filters = new Map<string, NativeToolModelFilter>();
    for (const loaded of this.registrations()) {
      if (!loaded.host) continue;
      const own = new Set((loaded.extension.tools ?? []).map(tool => tool.name));
      for (const [name, filter] of nativeToolModelFilters(loaded.host)) if (own.has(name)) filters.set(name, filter);
    }
    return filters;
  }
  panelFile(plugin: string, id: string): { file: string; mainChatOnly: boolean } {
    const { c } = this.page(plugin, id); if (c.kind === "fileViewer" || c.kind === "chatSurface") throw new Error("Not a bound panel");
    return { file: c.file, mainChatOnly: c.kind === "sidebarEntry" };
  }
  credentialFields(id: string): string[] { return Object.entries(this.candidate(id).plugin.definition.configuration?.schema.properties ?? {}).filter(([, p]) => p.type === "string" && p.format === "secret-ref").map(([key]) => key); }
  credentialSlot(id: string, field: string): string {
    const source = this.source(id); if (!source || !this.credentialFields(id).includes(field)) throw new Error("No source-owned credential field");
    return pluginCredentialSlot(source, field, this.origin(id) === "built-in");
  }
  credentialBinding(id: string, field: string) {
    const current = this.current(id);
    if (!current) throw new Error("Credential consumer unavailable");
    const definition = this.candidate(id).plugin.definition, { source, native: loaded } = current;
    if (!definition.configuration || !loaded) throw new Error("No native credential consumer");
    if (messageUiDigest(loaded.settings) !== messageUiDigest(this.configuration(id))) throw new Error("Credential source settings changed; wait for idle rebind");
    const property = definition.configuration.schema.properties[field], values = loaded.settings;
    const resolved = resolveCredentialField(definition.configuration.schema, values, field);
    if (!property || property.type !== "string" || property.format !== "secret-ref" || !resolved?.endpoint) throw new Error("Choose a supported destination");
    const reference = values[field]; if (typeof reference !== "string" || (reference !== "" && !parseVaultReference(reference))) throw new Error("Invalid credential reference");
    // Persist only the approved installation, content, settings and exact request policy.
    // An open picker or an in-flight use must still belong to this particular publication.
    const slot = this.credentialSlot(id, field);
    const consumer = slot + digest(JSON.stringify([source.digest, values, property, resolved.endpoint, resolved.hosts, resolved.auth]));
    const approvalContext = digest(JSON.stringify([source.revision, consumer]));
    return { consumer, approvalContext, slot, reference, endpoint: resolved.endpoint, source: source.identity, revision: source.revision,
      plugin: id, field, title: property.title, keyHints: resolved.keyHints, hosts: resolved.hosts, auth: resolved.auth, label: `${definition.name} · ${property.title}` };
  }
  credentialBindingForSource(source: string, field: string) {
    // Resolve identity first; credentialBinding revalidates only that exact consumer.
    const owners = [...this.loaded.values()].filter(l => l.source.identity === source);
    if (owners.length !== 1) throw new Error("No unique native source"); return this.credentialBinding(owners[0]!.source.plugin, field);
  }
}
