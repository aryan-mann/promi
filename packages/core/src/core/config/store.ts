import { subagentsSettingsSchema, type SubagentsSettings } from "./entries/subagents.js";
import { personalizationSchema } from "./entries/personalization.js";
import { withPendingVisibility } from "./entries/models.js";
import { mergePluginSettings } from "./entries/plugins.js";
import { voiceFromPlugin } from "./entries/voice.js";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

import type { AppPaths } from "@promi/config";
import {
  VOICE_OWNER,
  pluginIdSchema,
  privateCredentialReferencesSchema,
  privateCredentialSlotIdSchema,
  vaultReferenceSchema,
  productConfigSchema,
  productConfigUpdateSchema,
  type ProductConfig,
  type ProductConfigState,
  type ProductConfigUpdate,
  type PrivateCredentialReferencesSnapshot,
  type UnreadableSettingsFile,
} from "@promi/protocol";
import { z } from "zod";
import { refuseNewerStore } from "../lifecycle/profile-version.js";
import {
  readSettingsJson,
  setAsideSettingsFile,
  unreadableSettingsFile,
  UnreadableSettingsFileError,
  writeSettingsFileDurably,
} from "./settings-file.js";

import {
  ConfigCatalogue,
  checkRevision,
  describeConfig,
  prepareDocumentMutation,
  validateDocumentChange,
  searchConfigs,
  type DelegatedConfig,
  type ConfigDescription,
  type ConfigEntry,
  type ConfigEffect,
  type PreparedConfigValue,
  type ConfigRuntimeContext,
  type PreparedConfigMutation,
} from "./registry.js";
import {
  assertSafeCredentialRoute,
  credentialRouteSchema,
  type CredentialRoute,
} from "./entries/credential-routes.js";
import { PRODUCT_CONFIG_KEYS, productConfigRegistry } from "./entries/index.js";

const STORE_VERSION = 4;
const LEGACY_META_CHATS_PLUGIN_ID = "pi-keep-me-updated";
const META_CHATS_PLUGIN_ID = "pi-meta-chats";
const storedEntrySchema = z.object({
  schemaVersion: z.number().int().positive(),
  revision: z.number().int().nonnegative(),
  value: z.unknown(),
}).strict();
const storedDocumentSchema = z.object({
  version: z.literal(STORE_VERSION),
  configs: z.record(z.string().min(1).max(160), storedEntrySchema),
}).strict();
type StoredDocument = z.infer<typeof storedDocumentSchema>;

const legacyStoredConfigV3Schema = z.object({
  version: z.literal(3),
  timezone: productConfigSchema.shape.timezone,
  sandbox: productConfigSchema.shape.sandbox,
  plugins: productConfigSchema.shape.plugins,
  models: productConfigSchema.shape.models,
}).strict();
const legacyStoredConfigV2Schema = z.object({
  version: z.literal(2),
  sandbox: productConfigSchema.shape.sandbox,
  plugins: productConfigSchema.shape.plugins,
}).strict();
const legacyStoredConfigV1Schema = z.object({
  version: z.literal(1),
  sandbox: productConfigSchema.shape.sandbox,
}).strict();

export interface ResolvedCredentialRoute extends CredentialRoute {
  value: string;
}

/** Own durable configuration definitions without ever persisting credential values. */
export class ProductConfigStore {
  private document: StoredDocument = defaultDocument();
  private unreadableFile: UnreadableSettingsFile | undefined;
  private githubToken: string | undefined;
  private readonly listeners = new Set<(effects: readonly ConfigEffect[]) => void>();
  private readonly env: Readonly<NodeJS.ProcessEnv>;
  private readonly resolveGithubToken: () => string | undefined;
  private modelEnabled: ((provider: string, id: string) => boolean) | undefined;
  private pluginSetupOwner: symbol | undefined;

  constructor(
    private readonly paths: AppPaths,
    options: {
      env?: Readonly<NodeJS.ProcessEnv>;
      resolveGithubToken?: () => string | undefined;
    } = {},
  ) {
    this.env = options.env ?? process.env;
    this.resolveGithubToken = options.resolveGithubToken ?? (() => githubTokenFromCli(this.env));
    this.load();
    this.refreshCredentials();
    if (this.canAutoWrite()) this.write();
  }

  /** The broken config.json Promi is refusing to use or overwrite, if any. */
  unreadable(): UnreadableSettingsFile | undefined {
    return this.unreadableFile;
  }

  /** Set an unreadable config.json aside and start again from protected defaults. */
  resetUnreadable(now = new Date()): ProductConfigState {
    this.assertPluginMutationAccess();
    // A file the user repaired in the meantime is kept rather than discarded.
    this.load();
    if (this.unreadableFile) {
      if (existsSync(this.paths.configFile)) setAsideSettingsFile(this.paths.configFile, now);
      this.document = defaultDocument();
      this.unreadableFile = undefined;
    }
    this.refreshCredentials();
    this.write();
    this.publish();
    return this.snapshot();
  }

  snapshot(): ProductConfigState {
    const timezone = this.timezoneValue();
    return {
      value: {
        ...(timezone ? { timezone } : {}),
        sandbox: { ...this.sandboxValue() },
        plugins: clonePlugins(this.pluginsValue()),
        models: cloneModels(this.modelsValue()),
        modelSelector: structuredClone(this.modelSelectorValue()),
        compaction: { ...this.compactionValue() },
        dictation: cloneDictation(this.dictationValue()),
        voice: this.voice(),
        subagents: { types: this.subagentTypes() },
      },
      revisions: Object.fromEntries(productConfigRegistry.keys().map((key) => [key, this.entry(key).revision])),
      availability: {
        githubToken: Boolean(this.githubToken),
      },
    };
  }

  /**
   * Let settings that name a chat model reject unknown or disabled ones. Model settings are built
   * from this store, so the check is attached once both exist.
   */
  setModelAvailability(modelEnabled: (provider: string, id: string) => boolean): void {
    this.modelEnabled = modelEnabled;
  }

  /** The model that writes compaction summaries; an empty model means each chat's own. */
  compactionModel(): ProductConfig["compaction"] {
    return { ...this.compactionValue() };
  }

  /** Dictation's transcription service and the on-device voice. */
  voice(): ProductConfig["voice"] {
    return { ...(this.entry(PRODUCT_CONFIG_KEYS.voice).value as ProductConfig["voice"]) };
  }

  /** Drop a retired plugin's on/off choice and settings. */
  forgetPlugin(id: string): ProductConfigState {
    const pluginId = pluginIdSchema.parse(id);
    const current = this.pluginsValue();
    if (!Object.hasOwn(current.overrides, pluginId) && !Object.hasOwn(current.configurations, pluginId)) return this.snapshot();
    const overrides = { ...current.overrides }; delete overrides[pluginId];
    const configurations = { ...current.configurations }; delete configurations[pluginId];
    this.replaceValue(PRODUCT_CONFIG_KEYS.plugins, { ...current, overrides, configurations });
    return this.snapshot();
  }

  /** The language people dictate in and the words dictation should spell right. */
  dictation(): ProductConfig["dictation"] {
    return cloneDictation(this.dictationValue());
  }

  /** Compatibility adapter for the existing renderer and authenticated HTTP update surface. */
  update(input: ProductConfigUpdate): ProductConfigState {
    const changes = productConfigRegistry.prepareAppUpdate(productConfigUpdateSchema.parse(input), key => {
      this.assertWritableSchemaVersion(key);
      return this.entry(key);
    }, this.runtimeContext());
    this.replaceValues(changes);
    return this.snapshot();
  }

  reload(owner?: symbol): ProductConfigState {
    this.assertPluginMutationAccess(owner);
    this.load();
    this.refreshCredentials();
    if (this.canAutoWrite()) this.write();
    this.publish();
    return this.snapshot();
  }

  catalogue<Plan>(delegated: readonly DelegatedConfig<Plan>[], options: {
    signal: AbortSignal;
    documentPlan(prepared: PreparedConfigMutation): Plan;
  }) {
    return new ConfigCatalogue(productConfigRegistry.visible(), delegated, key => this.entry(key),
      { ...this.runtimeContext(), signal: options.signal }, prepared => {
        this.assertWritableSchemaVersion(prepared.key);
        return options.documentPlan(prepared);
      });
  }

  searchConfigs(query = "") {
    return searchConfigs(productConfigRegistry.visible(), query);
  }

  describeConfig(key: string): ConfigDescription {
    return describeConfig(productConfigRegistry.definition(key), { ...this.entry(key), runtime: this.runtimeContext() });
  }

  prepareConfigMutation(
    key: string,
    operation: string,
    input: unknown,
    expectedRevision?: number,
  ): PreparedConfigMutation {
    this.assertWritableSchemaVersion(key);
    const entry = this.entry(key);
    checkRevision(key, entry.revision, expectedRevision);
    return prepareDocumentMutation(productConfigRegistry.definition(key), { ...entry, runtime: this.runtimeContext() }, operation, input);
  }

  commitConfigMutation(prepared: PreparedConfigMutation): ConfigDescription {
    checkRevision(prepared.key, this.entry(prepared.key).revision, prepared.expectedRevision);
    this.replaceValues(new Map([[prepared.key, prepared]]));
    return this.describeConfig(prepared.key);
  }

  /** Credential for the trusted sandbox proxy; never pass this value to the command environment. */
  githubTokenForSandbox(): string | undefined {
    if (!this.sandboxValue().passGithubToken) return undefined;
    return this.githubToken;
  }

  /** Resolve enabled custom routes for a one-shot trusted worker without exposing values publicly. */
  credentialRoutesForSandbox(): ResolvedCredentialRoute[] {
    const resolved: ResolvedCredentialRoute[] = [];
    const exposedValues = new Map<string, string>();
    for (const route of this.credentialRoutesValue()) {
      assertSafeCredentialRoute(route);
      if (!route.enabled) continue;
      const sourceEnv = route.sourceEnvs.find((name) => Boolean(this.env[name]?.trim()));
      if (!sourceEnv) continue;
      const value = this.env[sourceEnv];
      if (!value) continue;
      if (/[\r\n]/.test(value)) {
        throw new Error(`Credential ${sourceEnv} contains unsupported line breaks`);
      }
      for (const name of route.exposeAs) {
        const previous = exposedValues.get(name);
        if (previous !== undefined && previous !== value) {
          throw new Error(`Credential environment alias ${name} maps to multiple values`);
        }
        exposedValues.set(name, value);
      }
      resolved.push({ ...route, value });
    }
    return resolved;
  }

  /** Credential available to trusted core integrations without exposing it to the renderer. */
  githubTokenForCore(): string | undefined {
    return this.githubToken;
  }

  /** Metadata only. An unreadable/newer selection store must never mean legacy fallback. */
  privateCredentialSelections(): PrivateCredentialReferencesSnapshot {
    if (this.unreadableFile) throw new Error("Private credential selections are unavailable until settings are repaired.");
    this.assertWritableSchemaVersion(PRODUCT_CONFIG_KEYS.privateCredentials);
    const entry = this.entry(PRODUCT_CONFIG_KEYS.privateCredentials);
    const parsed = privateCredentialReferencesSchema.safeParse(entry.value);
    if (!parsed.success) throw new Error("Private credential selections are unavailable.");
    return { revision: entry.revision, references: { ...parsed.data.references } };
  }

  /**
   * Host-only selection publication, after UUID/source/destination approval in CredentialVault.
   * This stores no grants or values. Clearing is explicit; parse/write failure never clears it.
   */
  setPrivateCredentialSelection(slot: string, reference: string | undefined, expectedRevision: number): PrivateCredentialReferencesSnapshot {
    if (!privateCredentialSlotIdSchema.safeParse(slot).success
      || (reference !== undefined && !vaultReferenceSchema.safeParse(reference).success)
      || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw new Error("Invalid private credential selection.");
    }
    const current = this.privateCredentialSelections();
    if (current.revision !== expectedRevision) throw new Error("Private credential selections changed. Review the latest selection and try again.");
    if (current.revision >= Number.MAX_SAFE_INTEGER) throw new Error("Private credential selection revision is exhausted.");
    const references = { ...current.references };
    if (reference === undefined) delete references[slot];
    else references[slot] = reference;
    const value = privateCredentialReferencesSchema.safeParse({ references });
    if (!value.success) throw new Error("Invalid private credential selection.");
    const next: StoredDocument = { version: STORE_VERSION, configs: {
      ...this.document.configs,
      [PRODUCT_CONFIG_KEYS.privateCredentials]: {
        schemaVersion: productConfigRegistry.definition(PRODUCT_CONFIG_KEYS.privateCredentials).schemaVersion,
        revision: current.revision + 1,
        value: value.data,
      },
    } };
    // Publish only after durable storage succeeds; a failed save must not change in-memory mode.
    writeSettingsFileDurably(this.paths.configFile, `${JSON.stringify(next, null, 2)}\n`);
    this.document = next;
    this.publish();
    return this.privateCredentialSelections();
  }

  /** Core-only capability; never a model or transport argument. */
  reservePluginSetup(owner: symbol): void {
    if (this.pluginSetupOwner) throw new Error("Plugin setup already owns configuration publication");
    this.pluginSetupOwner = owner;
  }

  releasePluginSetup(owner: symbol): void {
    if (this.pluginSetupOwner === owner) this.pluginSetupOwner = undefined;
  }

  private assertPluginMutationAccess(owner?: symbol): void {
    if (this.pluginSetupOwner && this.pluginSetupOwner !== owner) {
      throw new Error("Plugin setup owns configuration publication; finish or retry it from chat");
    }
  }

  /** The user's notes about themselves (Markdown). */
  personalization(): string {
    return personalizationSchema.parse(this.entry(PRODUCT_CONFIG_KEYS.personalization).value).content;
  }

  setPersonalization(content: string): ProductConfigState {
    this.replaceValue(PRODUCT_CONFIG_KEYS.personalization, personalizationSchema.parse({ content }));
    return this.snapshot();
  }

  setPluginOverride(id: string, enabled: boolean | undefined, owner?: symbol): ProductConfigState {
    const pluginId = pluginIdSchema.parse(id);
    const current = this.pluginsValue();
    const overrides = { ...current.overrides };
    if (enabled === undefined) delete overrides[pluginId];
    else overrides[pluginId] = enabled;
    this.replaceValue(PRODUCT_CONFIG_KEYS.plugins, { ...current, overrides }, owner);
    return this.snapshot();
  }

  setPluginConfiguration(
    id: string,
    configuration: Readonly<Record<string, string | number | boolean>>,
    owner?: symbol,
  ): ProductConfigState {
    const pluginId = pluginIdSchema.parse(id);
    const next = mergePluginSettings(this.pluginsValue(), { configurations: { [pluginId]: configuration } });
    this.replaceValue(PRODUCT_CONFIG_KEYS.plugins, next, owner);
    return this.snapshot();
  }

  /** Effects are published once, after durable replacement. Reloads still invalidate all listeners. */
  subscribe(listener: (effects: readonly ConfigEffect[]) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  close(): void {
    this.listeners.clear();
  }

  private entry(key: string): ConfigEntry {
    const current = this.document.configs[key];
    return current
      ? productConfigRegistry.parseEntry(key, current)
      : productConfigRegistry.defaultEntry(key);
  }

  private timezoneEntryValue(): { value?: string } {
    return this.entry(PRODUCT_CONFIG_KEYS.timezone).value as { value?: string };
  }

  private timezoneValue(): string | undefined {
    return this.timezoneEntryValue().value;
  }

  private sandboxValue(): ProductConfig["sandbox"] {
    return this.entry(PRODUCT_CONFIG_KEYS.sandbox).value as ProductConfig["sandbox"];
  }

  private pluginsValue(): ProductConfig["plugins"] {
    return this.entry(PRODUCT_CONFIG_KEYS.plugins).value as ProductConfig["plugins"];
  }

  private modelsValue(): ProductConfig["models"] {
    return this.entry(PRODUCT_CONFIG_KEYS.models).value as ProductConfig["models"];
  }

  private modelSelectorValue(): ProductConfig["modelSelector"] {
    return this.entry(PRODUCT_CONFIG_KEYS.modelSelector).value as ProductConfig["modelSelector"];
  }

  private compactionValue(): ProductConfig["compaction"] {
    return this.entry(PRODUCT_CONFIG_KEYS.compaction).value as ProductConfig["compaction"];
  }

  private dictationValue(): ProductConfig["dictation"] {
    return this.entry(PRODUCT_CONFIG_KEYS.dictation).value as ProductConfig["dictation"];
  }


  /** Subagent types, validated against their schema on every read. */
  subagentTypes(): SubagentsSettings["types"] {
    return subagentsSettingsSchema.parse(this.entry(PRODUCT_CONFIG_KEYS.subagents).value).types;
  }

  private credentialRoutesValue(): CredentialRoute[] {
    return credentialRouteSchema.array().parse(
      this.entry(PRODUCT_CONFIG_KEYS.credentialRoutes).value,
    );
  }

  private runtimeContext(): ConfigRuntimeContext {
    return {
      environmentAvailable: (name) => name === "GH_TOKEN"
        ? Boolean(this.githubToken)
        : Boolean(this.env[name]?.trim()),
      ...(this.modelEnabled ? { modelEnabled: this.modelEnabled } : {}),
    };
  }

  private replaceValue(key: string, value: unknown, owner?: symbol): void {
    this.replaceValues(new Map([[key, { value }]]), owner);
  }

  private replaceValues(replacements: ReadonlyMap<string, PreparedConfigValue>, owner?: symbol): void {
    if (replacements.has(PRODUCT_CONFIG_KEYS.plugins)) this.assertPluginMutationAccess(owner);
    if (this.unreadableFile) throw new UnreadableSettingsFileError(this.unreadableFile);
    const configs = { ...this.document.configs };
    const effects = new Set<ConfigEffect>();
    const models = replacements.get(PRODUCT_CONFIG_KEYS.models);
    const runtime = models ? withPendingVisibility(this.runtimeContext(), models.value) : this.runtimeContext();
    for (const [key, change] of replacements) {
      this.assertWritableSchemaVersion(key);
      const definition = productConfigRegistry.definition(key);
      const current = this.entry(key);
      configs[key] = {
        schemaVersion: definition.schemaVersion,
        revision: current.revision + 1,
        value: validateDocumentChange(definition, { ...current, runtime }, change.value),
      };
      for (const effect of change.effects ?? []) effects.add(effect);
    }
    const next: StoredDocument = { version: STORE_VERSION, configs };
    // Failed persistence must not publish a new in-memory policy or selected credential mode.
    this.write(next);
    this.document = next;
    // Only sandbox policy uses the cached GitHub credential. Routes resolve on each invocation.
    if (replacements.get(PRODUCT_CONFIG_KEYS.sandbox)?.effects?.includes("refresh-credentials")) this.refreshCredentials();
    this.publish(Object.freeze([...effects]));
  }

  /** Unknown selected-mode semantics must not cause even an automatic formatting/default rewrite. */
  private canAutoWrite(): boolean {
    if (this.unreadableFile) return false;
    const stored = this.document.configs[PRODUCT_CONFIG_KEYS.privateCredentials];
    return !stored || stored.schemaVersion <= productConfigRegistry.definition(PRODUCT_CONFIG_KEYS.privateCredentials).schemaVersion;
  }

  private assertWritableSchemaVersion(key: string): void {
    const stored = this.document.configs[key];
    const supported = productConfigRegistry.definition(key).schemaVersion;
    if (stored && stored.schemaVersion > supported) {
      throw new Error(
        `Config ${key} uses newer schema version ${stored.schemaVersion}; this Promi supports ${supported}`,
      );
    }
  }

  private load(): void {
    const unreadable = (message: string) => {
      this.document = defaultDocument();
      this.unreadableFile = unreadableSettingsFile("config", this.paths.configFile, message);
    };
    // Missing settings use protected defaults. Existing explicit choices (including false)
    // are parsed unchanged; partial and unreadable settings already use these same defaults.
    const file = readSettingsJson(this.paths.configFile);
    if (file.kind === "missing") {
      this.document = defaultDocument();
      this.unreadableFile = undefined;
      return;
    }
    if (file.kind === "unreadable") return unreadable(file.message);
    const document = this.parse(file.value);
    if (!document) return unreadable("Its contents are not Promi settings.");
    this.document = document;
    this.unreadableFile = undefined;
  }

  private parse(raw: unknown): StoredDocument | undefined {
    // A newer Promi's configuration is refused, never replaced with defaults on the next save.
    refuseNewerStore(raw, STORE_VERSION, this.paths.configFile);
    try {
      const current = storedDocumentSchema.safeParse(raw);
      if (current.success) return normalizeDocument(current.data, !existsSync(this.paths.userInfoFile));

      const legacy = z.union([legacyStoredConfigV3Schema, legacyStoredConfigV2Schema, legacyStoredConfigV1Schema]).safeParse(raw);
      if (legacy.success) return documentFromLegacy(legacy.data);
    } catch {
      // Recognized legacy shapes with invalid values are treated like any other unreadable file.
    }
    return undefined;
  }

  private refreshCredentials(): void {
    this.githubToken =
      this.env.GH_TOKEN?.trim() ||
      (this.sandboxValue().passGithubToken ? this.resolveGithubToken() : undefined);
  }

  private write(document: StoredDocument = this.document): void {
    mkdirSync(dirname(this.paths.configFile), { recursive: true });
    writeSettingsFileDurably(this.paths.configFile, `${JSON.stringify(document, null, 2)}\n`);
  }

  private publish(effects: readonly ConfigEffect[] = []): void {
    for (const listener of this.listeners) listener(effects);
  }
}

function defaultDocument(): StoredDocument {
  return {
    version: STORE_VERSION,
    configs: Object.fromEntries(
      productConfigRegistry.keys().map((key) => [key, productConfigRegistry.defaultEntry(key)]),
    ),
  };
}

function normalizeDocument(document: StoredDocument, canMergePreferences: boolean): StoredDocument {
  const configs = { ...document.configs };
  const hadVoice = Object.hasOwn(configs, PRODUCT_CONFIG_KEYS.voice);
  for (const key of productConfigRegistry.keys()) {
    try {
      const stored = configs[key];
      const supported = productConfigRegistry.definition(key).schemaVersion;
      if (stored && stored.schemaVersion > supported) continue;
      configs[key] = stored
        ? productConfigRegistry.parseEntry(key, stored)
        : productConfigRegistry.defaultEntry(key);
    } catch {
      // A malformed selected-mode record must not silently restore legacy credentials.
      // Refuse the settings file without overwriting it; the private getter then fails closed.
      if (key === PRODUCT_CONFIG_KEYS.privateCredentials) throw new Error("Invalid private credential selections.");
      configs[key] = productConfigRegistry.defaultEntry(key);
    }
  }
  // Fold the retired setting into Personalization once, in the same atomic config write.
  // Preserve the original entry if the target is too large or uses a newer schema.
  const legacyKey = "core.shared_instructions";
  const legacy = configs[legacyKey];
  const personalKey = PRODUCT_CONFIG_KEYS.personalization;
  const personal = configs[personalKey];
  if (legacy?.schemaVersion === 1) {
    const instructions = z.object({ text: z.string().max(3000) }).strict().safeParse(legacy.value);
    if (instructions.success && !instructions.data.text.trim()) delete configs[legacyKey];
    else if (canMergePreferences && instructions.success && personal && personal.schemaVersion === productConfigRegistry.definition(personalKey).schemaVersion) {
      const before = personalizationSchema.parse(personal.value).content;
      const merged = personalizationSchema.safeParse({ content: `${before}${before ? "\n\n" : ""}## Standing preferences\n\n${instructions.data.text}` });
      if (merged.success && personal.revision < Number.MAX_SAFE_INTEGER) {
        configs[personalKey] = { ...personal, value: merged.data, revision: personal.revision + 1 };
        delete configs[legacyKey];
      }
    }
  }
  const storedPlugins = configs[PRODUCT_CONFIG_KEYS.plugins];
  const supportedPluginsVersion = productConfigRegistry.definition(
    PRODUCT_CONFIG_KEYS.plugins,
  ).schemaVersion;
  if (!storedPlugins || storedPlugins.schemaVersion <= supportedPluginsVersion) {
    const plugins = productConfigRegistry.parseEntry(
      PRODUCT_CONFIG_KEYS.plugins,
      storedPlugins ?? productConfigRegistry.defaultEntry(PRODUCT_CONFIG_KEYS.plugins),
    );
    configs[PRODUCT_CONFIG_KEYS.plugins] = {
      ...plugins,
      value: migrateMetaChatsPluginValue(plugins.value as ProductConfig["plugins"]),
    };
  }
  // Voice used to be a plugin: carry its settings over once, before Voice settings exist.
  // Its saved key choice stays in the plugin settings until Voice moves the approval.
  const plugins = configs[PRODUCT_CONFIG_KEYS.plugins]?.value as ProductConfig["plugins"] | undefined;
  if (!hadVoice && plugins && (Object.hasOwn(plugins.configurations, VOICE_OWNER) || Object.hasOwn(plugins.overrides, VOICE_OWNER))) {
    configs[PRODUCT_CONFIG_KEYS.voice] = { ...productConfigRegistry.defaultEntry(PRODUCT_CONFIG_KEYS.voice),
      value: voiceFromPlugin(plugins.configurations[VOICE_OWNER] ?? {}, plugins.overrides[VOICE_OWNER] === true) };
  }
  return { version: STORE_VERSION, configs };
}

function documentFromLegacy(config: Pick<ProductConfig, "sandbox"> & Partial<ProductConfig>): StoredDocument {
  // Only carry fields actually present in the old format. The registry fills every other default.
  const document = defaultDocument();
  const install = (key: string, value: unknown) => {
    document.configs[key] = { schemaVersion: 1, revision: 0, value };
  };
  if (config.timezone) install(PRODUCT_CONFIG_KEYS.timezone, { value: config.timezone });
  install(PRODUCT_CONFIG_KEYS.sandbox, config.sandbox);
  if (config.plugins) install(PRODUCT_CONFIG_KEYS.plugins, config.plugins);
  if (config.models) install(PRODUCT_CONFIG_KEYS.models, config.models);
  return normalizeDocument(document, false);
}

function migrateMetaChatsPluginValue(
  plugins: ProductConfig["plugins"],
): ProductConfig["plugins"] {
  const overrides = { ...plugins.overrides };
  const configurations = { ...plugins.configurations };
  if (
    overrides[META_CHATS_PLUGIN_ID] === undefined &&
    overrides[LEGACY_META_CHATS_PLUGIN_ID] !== undefined
  ) {
    overrides[META_CHATS_PLUGIN_ID] = overrides[LEGACY_META_CHATS_PLUGIN_ID];
  }
  if (
    configurations[META_CHATS_PLUGIN_ID] === undefined &&
    configurations[LEGACY_META_CHATS_PLUGIN_ID] !== undefined
  ) {
    configurations[META_CHATS_PLUGIN_ID] = configurations[LEGACY_META_CHATS_PLUGIN_ID];
  }
  delete overrides[LEGACY_META_CHATS_PLUGIN_ID];
  delete configurations[LEGACY_META_CHATS_PLUGIN_ID];
  return { overrides, configurations };
}

function clonePlugins(plugins: ProductConfig["plugins"]): ProductConfig["plugins"] {
  return {
    overrides: { ...plugins.overrides },
    configurations: Object.fromEntries(
      Object.entries(plugins.configurations).map(([id, configuration]) => [
        id,
        { ...configuration },
      ]),
    ),
  };
}

function cloneModels(models: ProductConfig["models"]): ProductConfig["models"] {
  return {
    providerOverrides: { ...models.providerOverrides },
    modelOverrides: { ...models.modelOverrides },
  };
}

function githubTokenFromCli(env: Readonly<NodeJS.ProcessEnv>): string | undefined {
  try {
    const result = spawnSync("gh", ["auth", "token"], {
      encoding: "utf8",
      env: { ...env },
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3_000,
      maxBuffer: 64 * 1024,
    });
    if (result.status !== 0) return undefined;
    return result.stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

function cloneDictation(value: ProductConfig["dictation"]): ProductConfig["dictation"] {
  return {
    language: value.language,
    vocabulary: value.vocabulary.map((hint) => ({ text: hint.text, soundsLike: [...hint.soundsLike] })),
  };
}
