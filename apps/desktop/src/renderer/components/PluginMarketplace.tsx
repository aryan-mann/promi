import { ComposerSendAccess } from "./ComposerSendAccess.js";
import { VaultReferenceInput } from "./VaultReferenceInput.js";
import { PluginPageApprovals } from "./PluginPageApprovals.js";
import { reloadApp, runPluginLifecycle, updatePlugin } from "@promi/client";
import { resolveCredentialField } from "@promi/protocol";
import type {
  CoreStateEnvelope,
  ManagedPlugin,
  PluginLifecycleRequest,
  PluginState,
  PluginUpdate,
} from "@promi/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Blocks, Ellipsis, Loader2, RefreshCw, RotateCcw, Search, ShieldAlert, Trash2, Undo2, Upload } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useId, useState, type ReactNode } from "react";

import {
  chatStateOptions,
  coreStateKey,
  settingsStateOptions,
  useCoreConnection,
} from "../app-state-query.js";
import { localPluginsOptions, localPluginControls, pendingLocalPluginRow, type LocalPluginActionName, type LocalPluginControls } from "../local-plugins.js";
import { workspaceTheme } from "../workspace-theme.js";
import { selectedStylesheet, pluginStylesheetsOptions, setPluginStylesOff, usePluginStylesOff } from "../plugin-styles.js";
import {
  modelEffortSelection,
  modelRefConfigurationUpdate,
  modelRefSelection,
  type PluginConfigurationValue,
  visiblePluginConfigurationEntries,
} from "../plugin-configuration.js";
import { ModelCatalogueSelect, ModelEffortSelect } from "./ModelEffortSelect.js";
import { Button } from "./ui/button.js";
import { Input } from "./ui/input.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./ui/select.js";
import { Switch } from "./ui/switch.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs.js";
import { toast } from "./ui/toast.js";
import { ToggleGroup, ToggleGroupItem } from "./ui/toggle-group.js";
import { SettingsIconButton, SettingsInfo, SettingsRow, SettingsSubpage } from "./SettingsSection.js";

const selectPlugins = (
  envelope: Extract<CoreStateEnvelope, { section: "settings" }>,
) => envelope.state.plugins;
const selectWorkingCount = (
  envelope: Extract<CoreStateEnvelope, { section: "chats" }>,
) => envelope.state.workingSessionIds.length;
const STARTING_PLUGIN_MESSAGE = "Native code loads once Promi finishes starting";
const DEFERRED_PLUGIN_MESSAGE = "Saved. Reload resources to apply.";
function pluginDisplayMessage(message: string | undefined): string | undefined {
  if (!message) return undefined;
  return message === STARTING_PLUGIN_MESSAGE ? "Plugins are starting." : message;
}
function isEffectivelyEnabled(plugin: PluginState): boolean {
  return plugin.status === "installing" ? plugin.preference !== "disabled" : plugin.enabled;
}
const ALL_PLUGINS = "__promi_all_plugins__";
/** The Settings source of plugins built in this profile; matches core's LOCAL_PLUGIN_SOURCE. */
const BUILT_BY_YOU = "Built by you";
/** Built-in sources come first; plugins without a collection and personal plugins come last. */
const FIRST_SOURCES = ["Core", "Optional"];
const LAST_SOURCES = ["Other plugins", BUILT_BY_YOU];
/** Built-in categories sort after the categories plugins bring. */
const LAST_CATEGORIES = ["Optional features", "Core"];

function rank(value: string, first: readonly string[], last: readonly string[]): number {
  if (first.includes(value)) return first.indexOf(value) - first.length;
  if (last.includes(value)) return 1 + last.indexOf(value);
  return 0;
}

/** Source filter chips in display order: Core, Optional, collections by name, then the rest. */
export function pluginSources(sources: Iterable<string>): string[] {
  return [...new Set(sources)].toSorted((left, right) =>
    rank(left, FIRST_SOURCES, LAST_SOURCES) - rank(right, FIRST_SOURCES, LAST_SOURCES) || left.localeCompare(right));
}

/** Plugins grouped under category headings: plugin categories by name, built-in ones last. */
export function pluginCategoryGroups(plugins: readonly PluginState[]): { category: string; plugins: PluginState[] }[] {
  const groups = new Map<string, PluginState[]>();
  for (const plugin of plugins) groups.set(plugin.category, [...(groups.get(plugin.category) ?? []), plugin]);
  return [...groups]
    .toSorted(([left], [right]) => rank(left, [], LAST_CATEGORIES) - rank(right, [], LAST_CATEGORIES) || left.localeCompare(right))
    .map(([category, members]) => ({
      category,
      plugins: members.toSorted((left, right) =>
        Number(right.canDisable) - Number(left.canDisable) || left.name.localeCompare(right.name)),
    }));
}
type UpdatePlugin = (id: string, update: PluginUpdate) => void;
type LocalPluginAction = (plugin: string, action: LocalPluginActionName) => void;
const LOCAL_ACTION_ICONS = { activate: Upload, rollback: Undo2, restore: RotateCcw, remove: Trash2 } as const;

/** Status and waiting-copy lines for a plugin built in this profile, under its description. */
function LocalPluginNotes({ controls }: { controls: LocalPluginControls }) {
  if (!controls.status && !controls.waiting) return null;
  return (
    <>
      {controls.status ? <p className="plugin-condition">{controls.status}</p> : null}
      {controls.waiting ? <p className="plugin-condition plugin-waiting">{controls.waiting}</p> : null}
    </>
  );
}

/** Version and removal actions are labeled rows, not competing icons on the plugin list. */
function LocalPluginActions({ plugin, controls, disabled, onAction }: {
  plugin: string;
  controls: LocalPluginControls;
  disabled: boolean;
  onAction: LocalPluginAction;
}) {
  return controls.actions.map(({ action, label }) => {
    const Icon = LOCAL_ACTION_ICONS[action];
    return <SettingsRow key={action} title={action === "remove" ? "Remove plugin" : label}
      description={action === "remove" ? "Takes the plugin out of use. You can restore it later." : undefined}
      control={<Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => onAction(plugin, action)}>
        <Icon aria-hidden="true" />{action === "remove" ? "Remove" : action === "rollback" ? "Roll back" : action === "restore" ? "Restore" : "Activate"}
      </Button>} />;
  });
}

/**
 * Dedicated appearance page for app-wide plugin styles and the recovery switch.
 */
export function PluginStylesSettings() {
  const connection = useCoreConnection();
  const off = usePluginStylesOff();
  const settingsRevision = useQuery({ ...settingsStateOptions(connection), select: (state) => state.revision }).data;
  const stylesheetsQuery = useQuery(pluginStylesheetsOptions(connection, settingsRevision));
  const selected = selectedStylesheet(stylesheetsQuery.data ?? [], workspaceTheme.use());
  const controlId = useId();
  if (!off && stylesheetsQuery.isPending) return <p role="status">Loading plugin styles…</p>;
  if (!off && stylesheetsQuery.error) return <div className="settings-row settings-row-stack"><p role="alert">{stylesheetsQuery.error.message}</p><Button type="button" variant="outline" onClick={() => void stylesheetsQuery.refetch()}>Try again</Button></div>;
  if (!selected && !off) return <SettingsRow title="Plugin styles" status="No plugin theme selected."
    info="Choose plugin themes in Appearance. To recover from a broken theme, open Promi with ?noPluginStyles=1." />;
  return (
    <SettingsRow semanticId="plugin-styles" title="Plugin styles" htmlFor={controlId}
      description={off ? "Off on this device." : selected?.plugin}
      info={<>If a plugin style makes Promi hard to use, turn this off, or open Promi with <code>?noPluginStyles=1</code>. Saved in this browser.</>}
      control={<Switch id={controlId} checked={!off} aria-label="Plugin styles" onCheckedChange={(on) => setPluginStylesOff(!on)} />} />
  );
}

function PluginDescription({ description }: { description: string }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <Button
      type="button"
      variant="ghost"
      className="plugin-description"
      data-semantic-id="plugin-description"
      aria-expanded={expanded}
      title={expanded ? "Collapse description" : "Show full description"}
      onClick={() => setExpanded((current) => !current)}
    >
      {description}
    </Button>
  );
}

function PluginConfigurationField({
  settingId,
  plugin,
  disabled,
  onChange,
}: {
  settingId: string;
  plugin: PluginState;
  disabled: boolean;
  onChange(update: Record<string, PluginConfigurationValue>, credentialSelections?: PluginUpdate["credentialSelections"]): void;
}) {
  const controlId = useId();
  const schema = plugin.configurationSchema;
  const property = schema?.properties[settingId];
  if (!schema || !property) return null;
  const configuration = plugin.configuration;
  const availability = plugin.configurationAvailability?.[settingId];
  const current = configuration[settingId] ?? property.default;
  let control;
  // Key pickers take the whole right side; where the key may go is explained behind the (i).
  let wide = false;
  let note: string | undefined;

  if (property.type === "boolean") {
    control = (
      <Switch
        id={controlId}
        checked={typeof current === "boolean" ? current : property.default}
        disabled={disabled}
        aria-label={property.title}
        onCheckedChange={(value) => onChange({ [settingId]: value })}
      />
    );
  } else if (property.type === "string" && property.format === "secret-ref") {
    const resolved = resolveCredentialField(schema, configuration, settingId);
    const context = plugin.credentialConsumers?.[settingId];
    const endpoint = context?.endpoint === resolved?.endpoint ? context?.endpoint : undefined;
    wide = true;
    note = endpoint && resolved ? `Used only by this plugin, and only on ${resolved.hosts.join(", ")}.` : undefined;
    const placement = !resolved ? "" : "query" in resolved.auth ? ` Sent as the ${resolved.auth.query} query parameter.`
      : resolved.auth.header.toLowerCase() === "authorization" && resolved.auth.prefix === "Bearer " ? " Sent as a Bearer token."
      : ` Sent in the ${resolved.auth.header} header.`;
    if (note) note += placement;
    control = <div className="plugin-configuration-key">
      <VaultReferenceInput value={typeof current === "string" ? current : property.default} label={property.title} hideLabel keyHints={resolved?.keyHints} requiredHosts={endpoint ? resolved?.hosts : undefined} disabled={disabled || !endpoint} onChange={(value, selection) => {
        if (value && (!selection || !context)) return;
        onChange({ [settingId]: value }, selection && context ? { [settingId]: { ...selection, ...context } } : undefined);
      }} />
      {endpoint ? null : <p>{plugin.enabled ? "Choose a trusted HTTPS destination first." : "Turn the plugin on to choose a key."}</p>}
    </div>;
  } else if (property.type === "string" && property.providerModels) {
    const { setting, choices } = property.providerModels;
    const provider = configuration[setting] ?? schema.properties[setting]?.default;
    if (typeof provider !== "string" || !Object.hasOwn(choices, provider) || !choices[provider]?.length) return null;
    const models = choices[provider].map(({ id, name }) => ({ provider, id, name, authenticated: true, supportedThinkingLevels: ["off" as const] }));
    const selected = typeof current === "string" && current ? current : models[0]?.id;
    control = <ModelCatalogueSelect id={controlId} models={models} model={selected ? `${provider}/${selected}` : ""} disabled={disabled}
      onModelChange={value => onChange({ [settingId]: value.slice(provider.length + 1) })} />;
  } else if (property.type === "string" && property.format === "model-ref") {
    const selection = modelRefSelection(settingId, property, schema, configuration);
    const effort = modelEffortSelection(property, schema, configuration);
    control = (
      <ModelEffortSelect
        id={controlId}
        model={selection.value}
        defaultModel={{ value: selection.defaultValue, label: "Default" }}
        {...(effort ? { effort: { value: effort.value, allowed: effort.allowed } } : {})}
        disabled={disabled}
        onModelChange={(value) => onChange(modelRefConfigurationUpdate(settingId, property, value))}
        onEffortChange={(value) => { if (effort) onChange({ [effort.settingId]: value }); }}
      />
    );
  } else if (property.type === "string" && property.enum) {
    const selected = typeof current === "string" ? current : property.default;
    const selectedLabel = property.enumOptions?.[selected]?.label ?? selected;
    control = (
      <Select
        value={selected}
        disabled={disabled}
        onValueChange={(next) => {
          if (next !== null) onChange({ [settingId]: next });
        }}
      >
        <SelectTrigger id={controlId} className="plugin-configuration-select">
          <SelectValue>{selectedLabel}</SelectValue>
        </SelectTrigger>
        <SelectContent align="end">
          {property.enum.filter(option => !property.enumOptions?.[option]?.hidden).map((option) => (
            <SelectItem value={option} key={option} disabled={availability?.[option]?.available === false}>
              <span>
                {property.enumOptions?.[option]?.label ?? option}
                {property.enumOptions?.[option]?.description ? <small className="block text-muted-foreground">{property.enumOptions[option].description}</small> : null}
                {availability?.[option] ? <small className="block text-muted-foreground">{availability[option].message}</small> : null}
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  } else if (property.type === "string") {
    const selected = typeof current === "string" ? current : property.default;
    control = (
      <Input
        id={controlId}
        key={`${settingId}-${selected}`}
        defaultValue={selected}
        minLength={property.minLength}
        maxLength={property.maxLength}
        disabled={disabled}
        onBlur={(event) => {
          if (event.currentTarget.value !== selected) {
            onChange({ [settingId]: event.currentTarget.value });
          }
        }}
      />
    );
  } else {
    const selected = typeof current === "number" ? current : property.default;
    control = (
      <Input
        id={controlId}
        key={`${settingId}-${String(selected)}`}
        type="number"
        defaultValue={selected}
        min={property.minimum}
        max={property.maximum}
        step={property.multipleOf ?? (property.type === "integer" ? 1 : "any")}
        disabled={disabled}
        onBlur={(event) => {
          const next = event.currentTarget.valueAsNumber;
          if (Number.isFinite(next) && next !== selected) onChange({ [settingId]: next });
        }}
      />
    );
  }

  const available = availability?.[String(current)]?.message;
  return <SettingsRow semanticId="plugin-setting" title={property.title} htmlFor={wide ? undefined : controlId}
    description={property.description} info={note} control={control}
    status={available ? <p role="status">{available}</p> : undefined} />;
}

export function PluginSettingsPage({
  plugin,
  disabled,
  management,
  onUpdate,
}: {
  plugin: PluginState;
  disabled: boolean;
  management: ReactNode;
  onUpdate: UpdatePlugin;
}) {
  const schema = plugin.configurationSchema;

  return (
    <div className="plugin-configuration-page" data-semantic-id="plugin-settings">
      <SettingsRow title="About" status={<p className="settings-line-prose">{plugin.description}</p>} />
      <Tabs defaultValue="configuration" className="plugin-settings-tabs" data-semantic-id="plugin-settings-tabs">
        <TabsList variant="line" aria-label={`${plugin.name} settings`}>
          <TabsTrigger value="configuration">Configuration</TabsTrigger>
          <TabsTrigger value="access">Access</TabsTrigger>
          <TabsTrigger value="management">Manage</TabsTrigger>
        </TabsList>
        <TabsContent value="configuration" keepMounted>
          {schema && visiblePluginConfigurationEntries(schema).length > 0 ? (
            <div className="plugin-configuration-fields">
              {visiblePluginConfigurationEntries(schema).map(([settingId]) => (
                <PluginConfigurationField
                  key={settingId}
                  settingId={settingId}
                  plugin={plugin}
                  disabled={disabled}
                  onChange={(configuration, credentialSelections) => onUpdate(plugin.id, { configuration, ...(credentialSelections ? { credentialSelections } : {}) })}
                />
              ))}
            </div>
          ) : <p className="plugin-section-empty">No configuration needed.</p>}
        </TabsContent>
        <TabsContent value="access">
          <ComposerSendAccess plugin={plugin.id} />
          <PluginPageApprovals plugin={plugin.id} />
        </TabsContent>
        <TabsContent value="management">{management}</TabsContent>
      </Tabs>
    </div>
  );
}

function PluginRow({
  plugin,
  managed,
  updating,
  retrying,
  disconnected,
  onConfigure,
  onUpdate,
  onRetry,
  hideMessage = false,
}: {
  plugin: PluginState;
  managed?: ManagedPlugin;
  updating: boolean;
  retrying: boolean;
  disconnected: boolean;
  onConfigure(): void;
  onUpdate: UpdatePlugin;
  onRetry(): void;
  hideMessage?: boolean;
}) {
  // "installing" means saved but waiting to apply; the switch shows what was chosen and can be flipped back.
  const waiting = plugin.status === "installing";
  const installing = waiting || updating;
  const on = isEffectivelyEnabled(plugin);
  const controls = managed ? localPluginControls(managed) : undefined;
  const isStarting = plugin.message === STARTING_PLUGIN_MESSAGE;
  const isError = plugin.status === "unavailable" && !isStarting;
  const displayMessage = pluginDisplayMessage(plugin.message);
  return (
    <motion.article layout="position" className="plugin-card" data-enabled={plugin.enabled}
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.16 }}>
      <SettingsRow
        title={<>{plugin.name}{controls?.version ? <span className="plugin-card-version"> ({controls.version})</span> : null}</>}
        info={<>
          <p>{plugin.description}</p>
          {plugin.restyles ? <p>Changes how Promi looks.</p> : null}
          {plugin.condition ? <p>{plugin.condition.message}</p> : null}
        </>}
        status={<>
          {updating ? <p className="plugin-error" role="status">Saving…</p>
            : displayMessage && !hideMessage ? <p className={isError ? "plugin-error plugin-error-danger" : "plugin-error"} role={isError ? "alert" : "status"}>{displayMessage}</p>
            : null}
          {controls ? <LocalPluginNotes controls={controls} /> : null}
          {managed?.applyPending ? <p className="plugin-condition" role="status">{managed.applyPending}</p> : null}
        </>}
        control={<>
          {isError ? (
            <Button type="button" variant="outline" size="xs" disabled={disconnected || updating || retrying} onClick={onRetry}>
              <RefreshCw aria-hidden="true" className={retrying ? "settings-icon-spin" : undefined} />
              {retrying ? "Retrying…" : "Retry"}
            </Button>
          ) : null}
          {plugin.restyles ? <span className="plugin-condition">Select in Appearance</span> : <>
          <Switch
            checked={on}
            disabled={disconnected || updating || !plugin.canDisable}
            aria-label={
              plugin.canDisable
                ? `${on ? "Disable" : "Enable"} ${plugin.name}`
                : `${plugin.name} is ${on ? "enabled" : "disabled"} and cannot be changed`
            }
            onCheckedChange={(enabled) =>
              onUpdate(plugin.id, { preference: enabled ? "enabled" : "disabled" })
            }
          />
          <span className="sr-only" aria-live="polite">
            {installing
              ? displayMessage ?? "Saving…"
              : isError
                ? "Needs attention"
                : plugin.enabled
                  ? "Enabled"
                  : "Disabled"}
          </span></>}
          <SettingsIconButton label={`Settings for ${plugin.name}`} icon={Ellipsis} onClick={onConfigure} />
        </>} />
    </motion.article>
  );
}

/** A plugin built in this profile that is not discovered right now (removed): one line. */
function UndiscoveredLocalPluginRow({ managed, onConfigure }: { managed: ManagedPlugin; onConfigure(): void }) {
  const controls = localPluginControls(managed);
  const note = [controls.status, controls.waiting].filter(Boolean).join(" · ");
  return (
    <div className="plugin-removed-row" title={note}>
      <span className="plugin-removed-name">{managed.plugin}</span>
      {controls.version ? <span className="plugin-card-version">({controls.version})</span> : null}
      {note ? <span className="plugin-removed-note">{note}</span> : null}
      <SettingsIconButton label={`Settings for ${managed.plugin}`} icon={Ellipsis} onClick={onConfigure} />
    </div>
  );
}

const selectPluginMode = (envelope: Extract<CoreStateEnvelope, { section: "settings" }>) => envelope.state.pluginMode;

export function PluginSettings({ headerAction }: { headerAction?: ReactNode } = {}) {
  const connection = useCoreConnection();
  const mode = useQuery({ ...settingsStateOptions(connection), select: selectPluginMode });
  if (mode.isPending) return <p role="status">Loading plugin availability…</p>;
  if (mode.error) return <p role="alert">{mode.error.message}</p>;
  if (mode.data === "disabled") return <section data-semantic-id="pluginless-settings"><strong>Pluginless v1</strong><p>Plugins are turned off in this version of Promi.</p></section>;
  return <EnabledPluginSettings headerAction={headerAction} />;
}

function EnabledPluginSettings({ headerAction }: { headerAction?: ReactNode }) {
  const connection = useCoreConnection();
  const queryClient = useQueryClient();
  const [selectedPluginId, setSelectedPluginId] = useState<string>();
  const [selectedSource, setSelectedSource] = useState(ALL_PLUGINS);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<"all" | "on" | "off">("all");
  const [pendingMutationIds, setPendingMutationIds] = useState<ReadonlySet<string>>(() => new Set());
  const { data: plugins = [] } = useQuery({
    ...settingsStateOptions(connection),
    select: selectPlugins,
  });
  const { data: workingCount = 0 } = useQuery({
    ...chatStateOptions(connection),
    select: selectWorkingCount,
  });
  const mutation = useMutation({
    mutationFn: async ({ id, update }: { id: string; update: PluginUpdate }) => {
      if (!connection) throw new Error("Promi is not connected");
      return updatePlugin(connection, id, update);
    },
    onMutate: ({ id }) => {
      setPendingMutationIds((prev) => new Set([...prev, id]));
    },
    onSuccess: () => {
      if (connection) {
        void queryClient.invalidateQueries({ queryKey: coreStateKey(connection, "settings") });
      }
    },
    onError: (error) => {
      toast.add({ title: "Couldn't change that plugin", description: error instanceof Error ? error.message : String(error), type: "error" });
    },
    onSettled: (_data, _error, { id }) => {
      setPendingMutationIds((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    },
  });
  const retry = useMutation({
    meta: { kind: "reload" },
    mutationFn: async (_id: string) => {
      if (!connection) throw new Error("Promi is not connected");
      await reloadApp(connection);
    },
    retry: false,
    onSuccess: () => {
      if (connection) {
        void queryClient.invalidateQueries({ queryKey: coreStateKey(connection, "settings") });
        void queryClient.invalidateQueries({ queryKey: coreStateKey(connection, "models") });
      }
    },
    onError: (error) => {
      toast.add({
        title: "Couldn’t apply the plugin change",
        description: error instanceof Error ? error.message : String(error),
        type: "error",
      });
    },
  });
  const { data: localPlugins = [] } = useQuery(localPluginsOptions(connection));
  const lifecycle = useMutation({
    mutationFn: async (request: PluginLifecycleRequest) => {
      if (!connection) throw new Error("Promi is not connected");
      return runPluginLifecycle(connection, request);
    },
    onSuccess: (result) => {
      const message = typeof result === "object" && result !== null && "message" in result ? result.message : undefined;
      if (typeof message === "string" && message) toast.add({ title: message });
      if (connection) {
        // A prefix match also refreshes the local plugin list.
        void queryClient.invalidateQueries({ queryKey: coreStateKey(connection, "settings") });
      }
    },
  });
  const runLocalPluginAction: LocalPluginAction = (plugin, action) => lifecycle.mutate({ action, plugin });
  const discoveredIds = new Set(plugins.map(plugin => plugin.id));
  const undiscovered = localPlugins.filter(managed => !managed.enabled && !discoveredIds.has(managed.plugin));
  const removedLocalPlugins = undiscovered.filter(managed => managed.current);
  const pendingRows = undiscovered.flatMap(managed => pendingLocalPluginRow(managed, BUILT_BY_YOU) ?? []);
  const pendingIds = new Set(pendingRows.map(plugin => plugin.id));
  const pluginRows = [...plugins, ...pendingRows];
  const managedFor = (id: string) => localPlugins.find((managed) => managed.plugin === id);
  const sources = pluginSources([
    ...pluginRows.map((plugin) => plugin.source),
    ...(removedLocalPlugins.length > 0 ? [BUILT_BY_YOU] : []),
  ]);
  const activeSource = sources.includes(selectedSource) ? selectedSource : ALL_PLUGINS;
  const messageCounts = new Map<string, number>();
  for (const plugin of plugins) if (plugin.message) messageCounts.set(plugin.message, (messageCounts.get(plugin.message) ?? 0) + 1);
  const sharedMessage = messageCounts.has(STARTING_PLUGIN_MESSAGE)
    ? STARTING_PLUGIN_MESSAGE
    : messageCounts.has(DEFERRED_PLUGIN_MESSAGE)
      ? DEFERRED_PLUGIN_MESSAGE
      : [...messageCounts].find(([, count]) => count > 1)?.[0];
  const hasWaitingPlugin = plugins.some((plugin) => plugin.status === "installing" || plugin.message === STARTING_PLUGIN_MESSAGE);
  const terms = search.trim().toLocaleLowerCase();
  const enabledCount = plugins.filter(isEffectivelyEnabled).length;
  const groups = pluginCategoryGroups(pluginRows.filter((plugin) =>
    (activeSource === ALL_PLUGINS || plugin.source === activeSource)
    && (status === "all" || (status === "on") === isEffectivelyEnabled(plugin))
    && (!terms || `${plugin.name} ${plugin.description} ${plugin.source}`.toLocaleLowerCase().includes(terms))));
  const visibleRemoved = status === "on" || (activeSource !== ALL_PLUGINS && activeSource !== BUILT_BY_YOU) ? []
    : removedLocalPlugins.filter(managed => !terms || `${managed.plugin} ${BUILT_BY_YOU}`.toLocaleLowerCase().includes(terms));
  const showRemoved = visibleRemoved.length > 0;
  const selectedPlugin = pluginRows.find((plugin) => plugin.id === selectedPluginId);
  const selectPlugin = (id: string | undefined) => {
    mutation.reset();
    lifecycle.reset();
    setSelectedPluginId(id);
  };
  const update: UpdatePlugin = (id, pluginUpdate) => {
    if (pendingIds.has(id)) {
      if (pluginUpdate.preference === "enabled") runLocalPluginAction(id, "activate");
      return;
    }
    mutation.mutate({ id, update: pluginUpdate });
  };

  const selectedManaged = selectedPluginId ? managedFor(selectedPluginId) : undefined;
  const lifecycleFeedback = <>
      {lifecycle.error ? (
        <p className="plugin-mutation-error">
          {lifecycle.error instanceof Error ? lifecycle.error.message : "Could not change the plugin."}
        </p>
      ) : null}
      {/* Older code over newer plugin data runs only after the user accepts the risk it described. */}
      {lifecycle.error instanceof Error && lifecycle.error.message.includes("confirm the data risk")
        && lifecycle.variables && lifecycle.variables.action !== "inspect" && lifecycle.variables.action !== "prepare"
        && lifecycle.variables.action !== "remove" ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={!connection || lifecycle.isPending}
            onClick={() => {
              const request = lifecycle.variables;
              if (request && (request.action === "activate" || request.action === "rollback" || request.action === "restore")) {
                lifecycle.mutate({ ...request, acceptDataDowngrade: true });
              }
            }}
          >
            <ShieldAlert />
            Accept the data risk and continue
          </Button>
        ) : null}

  </>;
  const managedActions = selectedManaged ? <LocalPluginActions plugin={selectedManaged.plugin}
    controls={localPluginControls(selectedManaged)} disabled={!connection || lifecycle.isPending}
    onAction={runLocalPluginAction} /> : null;

  if (selectedPlugin) {
    return (
      <SettingsSubpage title={selectedPlugin.name} onBack={() => selectPlugin(undefined)}>
        <PluginSettingsPage
          key={selectedPlugin.id}
          plugin={selectedPlugin}
          disabled={!connection || pendingMutationIds.has(selectedPlugin.id)}
          onUpdate={update}
          management={<>
            {selectedPlugin.restyles ? <SettingsRow title="Theme" description="Choose this theme in Settings → Appearance on each device."
              control={selectedPlugin.enabled && selectedPlugin.canDisable ?
                <Button variant="outline" size="sm" disabled={!connection || pendingMutationIds.has(selectedPlugin.id) || lifecycle.isPending}
                  onClick={() => update(selectedPlugin.id, { preference: "disabled" })}>Disable plugin</Button> : null} /> :
            <SettingsRow title="Enabled" description={pendingIds.has(selectedPlugin.id) ? "Turn on the prepared copy." : selectedPlugin.canDisable ? "Turn this plugin off without removing it." : "This plugin is required and can’t be turned off."}
              control={<Switch checked={isEffectivelyEnabled(selectedPlugin)}
                disabled={!connection || pendingMutationIds.has(selectedPlugin.id) || lifecycle.isPending || (pendingIds.has(selectedPlugin.id) && Boolean(selectedManaged?.applyPending)) || !selectedPlugin.canDisable}
                aria-label={`Enable ${selectedPlugin.name}`}
                onCheckedChange={(enabled) => update(selectedPlugin.id, { preference: enabled ? "enabled" : "disabled" })} />} />}
            {selectedPlugin.status === "unavailable" ? <SettingsRow title="Try loading again" status={pluginDisplayMessage(selectedPlugin.message)}
              control={<Button type="button" variant="outline" size="sm" disabled={!connection || retry.isPending || pendingMutationIds.has(selectedPlugin.id) || lifecycle.isPending}
                onClick={() => retry.mutate(selectedPlugin.id)}><RefreshCw aria-hidden="true" className={retry.isPending ? "settings-icon-spin" : undefined} />{retry.isPending ? "Retrying…" : "Retry"}</Button>} /> : null}
            {managedActions}
          </>}
        />
        {lifecycleFeedback}
        {mutation.error ? (
          <p className="plugin-mutation-error">
            {mutation.error instanceof Error ? mutation.error.message : "Could not update the plugin."}
          </p>
        ) : null}
      </SettingsSubpage>
    );
  }

  if (selectedManaged) {
    return <SettingsSubpage title={selectedManaged.plugin} onBack={() => selectPlugin(undefined)}>
      <LocalPluginNotes controls={localPluginControls(selectedManaged)} />
      {managedActions}
      {lifecycleFeedback}
    </SettingsSubpage>;
  }

  return (
    <motion.div className="plugin-marketplace" initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.2 }}>

      {sharedMessage ? <div className="settings-notice" role="status">
        {sharedMessage === STARTING_PLUGIN_MESSAGE ? <Loader2 aria-hidden="true" className="settings-icon-spin" /> : null}
        <span className="settings-notice-text">
          {sharedMessage === STARTING_PLUGIN_MESSAGE ? "Plugins are starting." : sharedMessage}
          {workingCount > 0 && hasWaitingPlugin
            ? ` ${workingCount === 1 ? "1 active chat is" : `${workingCount} active chats are`} finishing first.`
            : null}
        </span>
        {sharedMessage === DEFERRED_PLUGIN_MESSAGE ? (
          <Button type="button" variant="outline" size="xs" disabled={!connection || retry.isPending}
            onClick={() => retry.mutate("__reload__")}>
            <RefreshCw aria-hidden="true" className={retry.isPending ? "settings-icon-spin" : undefined} />
            {retry.isPending ? "Reloading…" : "Reload now"}
          </Button>
        ) : null}
      </div> : workingCount > 0 && hasWaitingPlugin ? (
        <div className="settings-notice" role="status">
          <Loader2 aria-hidden="true" className="settings-icon-spin" />
          <span className="settings-notice-text">
            Waiting for {workingCount === 1 ? "1 active chat" : `${workingCount} active chats`} to finish before applying plugin changes.
          </span>
        </div>
      ) : null}

      <div className="plugin-toolbar">
        <label className="model-search plugin-search">
          <Search aria-hidden="true" />
          <Input type="search" value={search} placeholder="Search plugins" aria-label="Search plugins"
            onChange={(event) => setSearch(event.target.value)} />
        </label>
        {sources.length > 1 ? (
          <ToggleGroup
            className="plugin-category-chips"
            value={[activeSource]}
            onValueChange={(value) => setSelectedSource(value[0] ?? ALL_PLUGINS)}
            size="sm"
            aria-label="Filter plugins by source"
          >
            <ToggleGroupItem value={ALL_PLUGINS}>All</ToggleGroupItem>
            {sources.map((source) => (
              <ToggleGroupItem value={source} key={source}>
                {source}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        ) : null}
        <div className="model-filter" role="group" aria-label="Show plugins">
          {(["all", "on", "off"] as const).map((value) => (
            <Button unstyled key={value} type="button" aria-pressed={status === value} onClick={() => setStatus(value)}>
              {status === value ? <motion.span layoutId="plugin-status-pill" className="model-filter-pill" aria-hidden="true"
                transition={{ type: "spring", stiffness: 520, damping: 40 }} /> : null}
              <span>{value === "all" ? `All · ${pluginRows.length}` : value === "on" ? `On · ${enabledCount}` : `Off · ${pluginRows.length - enabledCount}`}</span>
            </Button>
          ))}
        </div>
        {headerAction}
      </div>

      <section className="plugin-section" aria-label="Plugins">
        {activeSource === BUILT_BY_YOU ? (
          <p className="plugin-section-empty">Built with Promi in this profile. Ask a chat to make or change one.</p>
        ) : null}
        {groups.map(({ category, plugins: members }) => (
          <div className="plugin-category" key={category}>
            <h3 className="plugin-category-heading">{groups.length > 1 ? category : "Plugins"}{category === groups[0]?.category ? <SettingsInfo title="Plugins">Plugins can use the files and services Promi can. Turn on only plugins you trust.</SettingsInfo> : null}</h3>
            <div className="plugin-grid">
              <AnimatePresence initial={false} mode="popLayout">
              {members.map((plugin) => {
                const managed = managedFor(plugin.id);
                return (
                  <PluginRow
                    key={plugin.id}
                    plugin={plugin}
                    {...(managed && (managed.enabled || pendingIds.has(plugin.id)) ? { managed } : {})}
                    updating={pendingMutationIds.has(plugin.id) || (managed !== undefined && lifecycle.isPending) || (pendingIds.has(plugin.id) && Boolean(managed?.applyPending))}
                    retrying={retry.isPending && retry.variables === plugin.id}
                    disconnected={!connection || (retry.isPending && retry.variables !== plugin.id)}
                    onConfigure={() => selectPlugin(plugin.id)}
                    onUpdate={update}
                    onRetry={() => retry.mutate(plugin.id)}
                    hideMessage={plugin.message === sharedMessage}
                  />
                );
              })}
              </AnimatePresence>
            </div>
          </div>
        ))}
        {showRemoved ? (
          <div className="plugin-category">
            <h3 className="plugin-category-heading">Built by you, not on</h3>
            <div className="plugin-grid">
              {visibleRemoved.map((managed) => (
                <UndiscoveredLocalPluginRow
                  key={managed.plugin}
                  managed={managed}
                  onConfigure={() => selectPlugin(managed.plugin)}
                />
              ))}
            </div>
          </div>
        ) : null}
        {pluginRows.length === 0 && removedLocalPlugins.length === 0 ? <p className="plugin-section-empty">No plugins yet.</p>
          : groups.length === 0 && !showRemoved ? <p className="plugin-section-empty">No matching plugins.</p> : null}
      </section>

      {lifecycleFeedback}

      {mutation.error ? (
        <p className="plugin-mutation-error">
          {mutation.error instanceof Error ? mutation.error.message : "Could not update the plugin."}
        </p>
      ) : null}
    </motion.div>
  );
}
