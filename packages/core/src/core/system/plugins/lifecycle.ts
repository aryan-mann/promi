import { pluginStage } from "./operation-diagnostics.js";
import { createHash, randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

import type { ManagedPlugin, PluginLifecycleRequest } from "@promi/protocol";
import { assertOutsideNativeTask } from "@promi/runtime";
import { z } from "zod";

import { compatibilityOnlyLayout, discoverAgentPlugins, readAgentPlugin } from "./manifest.js";
import { AppError } from "../../transport/errors.js";
import { refuseNewerStore } from "../../lifecycle/profile-version.js";
import { sourceDigest } from "./source.js";
import type { ProductCall } from "../product-tools/tool-contracts.js";
import type { NativeProductApprovalPlans } from "../product-tools/approval-plans.js";

/**
 * Record format. Version 3 keeps one installed copy per slot (current, previous, pending) instead
 * of a growing revision catalogue. Versions 1 and 2 are migrated in place, with a backup.
 */
const RECORD_VERSION = 3;
const MAX_FILES = 2_000;
const MAX_BYTES = 50 * 1024 * 1024;
const SAFE_NAME = /^[a-z0-9][a-z0-9._-]{0,127}$/;
/** Names used by the storage layout itself. */
const RESERVED_NAMES = new Set(["active", "revisions", "lifecycle.json"]);
const SKIPPED = new Set([".git"]);
const SLOTS = ["current", "previous", "pending"] as const;
type Slot = (typeof SLOTS)[number];
const COPIES = ".copies";

const copySchema = z.object({
  /** Content digest; internal identity only, never something users choose. */
  id: z.string().regex(/^[0-9a-f]{16}$/),
  preparedAt: z.string(),
  source: z.string(),
  version: z.string().optional(),
  dataVersion: z.number().int().min(1).optional(),
  /** The copy restyles Promi's main window (`extensions["com.promi"].stylesheet`). */
  stylesheet: z.literal(true).optional(),
}).strict();

const entrySchema = z.object({
  /** Whether Promi loads `current`. Remove turns this off and keeps the copies. */
  enabled: z.boolean(),
  current: copySchema.optional(),
  previous: copySchema.optional(),
  /** Checked and waiting for the user's approval. */
  pending: copySchema.optional(),
  /** The newest data format any activated copy declared. Code rollback never lowers it. */
  data: z.object({ version: z.number().int().min(1), copy: z.string(), pluginVersion: z.string().optional() }).strict().optional(),
}).strict();

const recordSchema = z.object({
  version: z.literal(RECORD_VERSION),
  revision: z.number().int().nonnegative().optional(),
  plugins: z.record(z.string(), entrySchema),
}).strict();

/** Versions 1 and 2: digest-named revisions under `revisions/` and an active link. */
const legacyRecordSchema = z.object({
  version: z.union([z.literal(1), z.literal(2)]),
  plugins: z.record(z.string(), z.object({
    active: z.string().optional(),
    previous: z.string().optional(),
    revisions: z.array(copySchema),
    data: z.object({ version: z.number().int().min(1), revision: z.string() }).strict().optional(),
  }).strict()),
}).strict();

type LifecycleRecord = z.infer<typeof recordSchema>;
type LifecycleEntry = z.infer<typeof entrySchema>;
export type PluginCopy = z.infer<typeof copySchema>;

export interface PreparedPlugin {
  readonly plugin: string;
  readonly version?: string;
  readonly dataVersion?: number;
  readonly files: number;
  readonly warnings: readonly string[];
  /** `pending` waits for activation; `unchanged` is identical to what is already live. */
  readonly status: "pending" | "unchanged";
  readonly message: string;
}

export interface PluginActivationResult {
  readonly plugin: string;
  readonly enabled: boolean;
  readonly current?: string;
  readonly previous?: string;
  readonly title: string;
  readonly message: string;
}

type PluginMutation = Exclude<PluginLifecycleRequest, { action: "inspect" }>;
type PluginMutationResult = PreparedPlugin | PluginActivationResult;
type PluginLifecycleResult = { plugins: ManagedPlugin[] } | PluginMutationResult;

export interface PluginLifecycleHost {
  /** Where an existing plugin with this id comes from, or `undefined` when the id is free. */
  owner(id: string): "built-in" | { readonly root: string } | undefined;
  /**
   * Publish the selection once the host can safely reconcile. Reconcile with that
   * selection and the user's preference (`true` on, `undefined` cleared).
   */
  apply(id: string, enabled: true | undefined, publishSelection: () => void, restoreSelection: () => void, copyRoot?: string): Promise<void>;
  changed?(): void;
  /** The plugin's current status message, when it is unavailable. */
  problem(id: string): string | undefined;
  /** Whether the applied plugin offers a panel in the Canvas add menu. */
  hasCanvasPanel?(id: string): boolean;
  /**
   * Admit an external mutation synchronously (or throw).
   * The returned idempotent release is held through publication and apply. Prepare has no
   * known id at admission.
   */
  reserveMutation?(plugin?: string): () => void;
  /** Wait without holding publication authority or blocking admissions. */
  reserveQueuedMutation?(plugin: string): Promise<() => void>;
  /** Synchronously recheck the gate at publication (or throw); an id is not source authority. */
  assertMutationCurrent?(plugin?: string): void;
}

export interface PluginLifecyclePaths {
  /**
   * Profile-owned area: `<name>/{current,previous,pending}` links to the plugin's copies,
   * `active/` (the Agent Plugin discovery root, linking each enabled plugin's `current`) and the
   * record.
   */
  readonly managedPluginsDir: string;
  readonly agentPluginRoots: readonly string[];
}

const NO_HOST: PluginLifecycleHost = {
  owner: () => undefined,
  apply: async (_id, _enabled, publishSelection) => { publishSelection(); },
  problem: () => undefined,
};

/**
 * Local plugin lifecycle. `prepare` copies and checks an authoring folder into the plugin's
 * `pending` slot; `activate` (after the user approves) makes it `current` and keeps the old
 * `current` as the single `previous`; `rollback` swaps the two; `remove` turns the plugin off and
 * `restore` turns it back on. Chat and Settings call the same operations.
 *
 * Each slot is a symbolic link to a self-contained, content-named copy, so later edits to the
 * authoring folder never change installed code, and every switch is one atomic link rename:
 * discovery sees the old copy or the new one, never neither. The record is the source of truth;
 * links are derived from it and repaired at startup. Copies no slot points to are deleted.
 */
export class PluginLifecycle {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly waiting = new Map<string, number>();
  private queuedChanges = 0;
  private readonly applying = new Map<string, { message: string }>();
  private reviewedWrite: (() => void) | undefined;
  private reviewedCurrent: (() => void) | undefined;

  /** Host-safe-boundary operation, NOT a model-turn reload API. Uses this lifecycle's actual
   * mutation lease and private dispatch; never reacquires a lease after approval. The manager
   * ownerRevision must be its monotonic mutationRevision, not a digest or model argument.
   * Call only once the requesting native subtree has settled; host.apply may globally drain. */
  async runReviewed(
    input: { action: "prepare"; source: string } | { action: "activate" | "rollback" | "remove" | "restore"; plugin: string },
    call: ProductCall, approvals: NativeProductApprovalPlans, ownerRevision: () => number,
  ): Promise<unknown> {
    assertOutsideNativeTask("Reviewed plugin changes");
    if (!this.host.reserveMutation || !this.host.assertMutationCurrent) throw new Error("Owned lifecycle mutation capability is required");
    // Copy only public operation fields; a supplied acceptDataDowngrade can never enter dispatch.
    const request = input.action === "prepare"
      ? { action: "prepare" as const, source: input.source }
      : { action: input.action, plugin: input.plugin };
    const next = this.queue.then(async () => {
      const release = this.host.reserveMutation!(request.action === "prepare" ? undefined : request.plugin);
      try {
        await call.revalidate(); call.assertCurrent();
        const ownerEpoch = ownerRevision();
        const freeze = () => {
          const record = this.read();
          const copies = Object.entries(record.plugins).flatMap(([plugin, entry]) => SLOTS.flatMap(slot => {
            const copy = entry[slot];
            return copy ? [[plugin, slot, copy.id, sourceDigest(this.copyDir(plugin, copy.id))]] : [];
          }));
          const plugin = request.action === "prepare" ? undefined : request.plugin;
          const owner = plugin ? this.host.owner(plugin) : undefined;
          return JSON.stringify({ record, copies, owner, ownerEpoch: ownerRevision(),
            source: request.action === "prepare" ? { root: resolve(request.source), digest: sourceDigest(resolve(request.source)) } : undefined,
            risks: plugin ? Object.fromEntries(SLOTS.map(slot => [slot, this.dataRisk(plugin, slot)])) : {} });
        };
        const frozen = freeze();
        const check = () => {
          call.assertCurrent(); this.host.assertMutationCurrent!(request.action === "prepare" ? undefined : request.plugin);
          if (ownerRevision() !== ownerEpoch || freeze() !== frozen) throw new Error("Plugin source, owner, slots or data risk changed; review again");
        };
        const confirmation = Object.freeze({ title: "Approve this exact plugin operation?",
          message: "This may load local code. Plugin data is NOT rolled back with code. Review every data-risk warning; approval accepts only these exact warnings and slots.",
          details: Object.freeze({ label: "Source, slots and data risks", content: JSON.stringify({ request, frozen: JSON.parse(frozen) }, null, 2), format: "json" as const }) });
        const plan = approvals.prepare(call, confirmation, async () => {
          this.reviewedWrite = check; this.reviewedCurrent = () => call.assertCurrent();
          try {
            const result = await this.dispatch(request.action === "prepare" || request.action === "remove"
              ? request : { ...request, acceptDataDowngrade: true });
            await call.revalidate(); call.assertCurrent();
            return result;
          } finally { this.reviewedWrite = undefined; this.reviewedCurrent = undefined; }
        }, check);
        // Keep the original mutation lease until dispatch (or cancellation) settles.
        return await plan.execute(call, { status: "cancelled" });
      } finally { release(); }
    });
    this.queue = next.catch(() => undefined);
    return next;
  }

  constructor(
    private readonly paths: PluginLifecyclePaths,
    private readonly host: PluginLifecycleHost,
  ) {}

  /**
   * Migrate an older record and repair links before plugins are discovered. Call once at startup,
   * before anything reads `active/`.
   */
  static prepareStorage(paths: PluginLifecyclePaths): void {
    const lifecycle = new PluginLifecycle(paths, NO_HOST);
    if (!existsSync(lifecycle.recordFile)) return;
    const record = lifecycle.read();
    for (const [plugin, entry] of Object.entries(record.plugins)) {
      lifecycle.syncLinks(plugin, entry);
      lifecycle.collect(plugin, entry);
    }
    // Links dropped for missing copies are recorded too.
    lifecycle.write(record);
    lifecycle.removeLegacyRevisions(record);
  }

  /**
   * A distribution-owned successor may use newer data after explicit enablement. Retained local
   * rollback copies must share that monotonic fence. No copies, links or user data are changed.
   * Call inside the host's serialized reconciliation, before loading bundled code.
   */
  static noteBuiltInData(paths: PluginLifecyclePaths, plugin: string, version: number, pluginVersion?: string): void {
    if (!Number.isInteger(version) || version < 1 || !SAFE_NAME.test(plugin)) throw new Error("Invalid built-in plugin data version");
    const lifecycle = new PluginLifecycle(paths, NO_HOST);
    const record = lifecycle.read();
    const entry = record.plugins[plugin];
    if (!entry || entry.enabled || version <= (entry.data?.version ?? 0)) return;
    entry.data = { version, copy: "built-in", ...(pluginVersion ? { pluginVersion } : {}) };
    lifecycle.write(record);
  }

  get activeRoot(): string {
    return join(this.paths.managedPluginsDir, "active");
  }

  async run(request: PluginLifecycleRequest, approvedCopy?: { id: string; digest: string }): Promise<PluginLifecycleResult> {
    // An apply can be waiting for the very turn that asked to inspect it.
    if (request.action === "inspect") return { plugins: this.inspect() };
    assertOutsideNativeTask("The plugin lifecycle queue");
    if (this.queuedChanges >= 64) throw new Error("Too many plugin changes are queued. Try again after they finish.");
    const plugin = request.action === "prepare" ? undefined : request.plugin;
    if (plugin) this.waiting.set(plugin, (this.waiting.get(plugin) ?? 0) + 1);
    this.queuedChanges++;
    this.host.changed?.();
    const next = this.queue.then(async () => {
      let release: (() => void) | undefined;
      try {
        release = plugin && this.host.reserveQueuedMutation
          ? await this.host.reserveQueuedMutation(plugin) : this.host.reserveMutation?.(plugin);
      } finally {
        if (plugin) {
          const remaining = (this.waiting.get(plugin) ?? 1) - 1;
          if (remaining) this.waiting.set(plugin, remaining); else this.waiting.delete(plugin);
        }
      }
      try {
        pluginStage("copy-check");
        // A waiting activation or rollback may have changed while its card was open.
        // Check inside the reservation, including the exact data risk reviewed in Settings.
        const reviewed = "reviewed" in request ? request.reviewed : undefined;
        if (!approvedCopy && !reviewed) return await this.dispatch(request);
        if (request.action === "prepare") throw new Error("This operation does not select a copy");
        const { action, plugin } = request;
        const check = () => {
          const selected = this.loadTarget(plugin, action);
          if (approvedCopy && (selected?.id !== approvedCopy.id || selected.digest !== approvedCopy.digest)) throw new Error("The approved copy changed; review it again");
          if (reviewed) {
            const data = this.read({ readOnly: true }).plugins[plugin]?.data;
            if (selected?.id !== reviewed.id || data?.version !== reviewed.data?.version || data?.copy !== reviewed.data?.copy) {
              throw new Error("The plugin copy or its data changed. Review it again.");
            }
          }
        };
        check();
        this.reviewedWrite = check;
        try { return await this.dispatch(request); }
        finally { this.reviewedWrite = undefined; }
      } finally { release?.(); }
    }).finally(() => { this.queuedChanges--; this.host.changed?.(); });
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** Direct callers share admission with run, without reserving again inside dispatch. */
  prepare(source: string): PreparedPlugin {
    this.assertManagedRoots();
    const release = this.host.reserveMutation?.();
    try { return this.prepareMutation(source); }
    finally { release?.(); }
  }

  activate(plugin: string, options: { acceptDataDowngrade?: boolean } = {}): Promise<PluginActivationResult> {
    return this.mutate(plugin, () => this.activateMutation(plugin, options));
  }

  rollback(plugin: string, options: { acceptDataDowngrade?: boolean } = {}): Promise<PluginActivationResult> {
    return this.mutate(plugin, () => this.rollbackMutation(plugin, options));
  }

  remove(plugin: string): Promise<PluginActivationResult> {
    return this.mutate(plugin, () => this.removeMutation(plugin));
  }

  restore(plugin: string, options: { acceptDataDowngrade?: boolean } = {}): Promise<PluginActivationResult> {
    return this.mutate(plugin, () => this.restoreMutation(plugin, options));
  }

  private async mutate<T>(plugin: string, operation: () => Promise<T>): Promise<T> {
    assertOutsideNativeTask("Applying a plugin lifecycle change");
    const release = this.host.reserveMutation?.(plugin);
    try { return await operation(); }
    finally { release?.(); }
  }

  inspect(): ManagedPlugin[] {
    const record = this.read({ readOnly: true });
    return Object.entries(record.plugins).sort(([a], [b]) => a.localeCompare(b)).map(([plugin, entry]) => {
      const applyPending = this.applying.get(plugin)?.message ?? (this.waiting.has(plugin) ? "Queued · waiting to apply" : undefined);
      return { plugin, ...entry, ...(applyPending ? { applyPending } : {}) };
    });
  }

  /**
   * Why running the copy in `slot` (default: the rollback target) could misread this plugin's
   * data, or `undefined`. Plugin data is not rolled back with code: once a copy declaring data
   * version N has run, a copy declaring a lower or no version may meet data it does not understand.
   */
  dataRisk(plugin: string, slot: Slot = "previous"): string | undefined {
    const entry = this.read({ readOnly: true }).plugins[plugin];
    const target = entry?.[slot];
    if (!entry?.data || !target) return undefined;
    const declared = target.dataVersion;
    if (declared !== undefined && declared >= entry.data.version) return undefined;
    const newer = entry.data.pluginVersion ? `${plugin} ${entry.data.pluginVersion}` : "a newer copy";
    return `${plugin} ${label(target)} ${declared === undefined ? "declares no data version" : `reads data version ${String(declared)}`}, ` +
      `but ${newer} already used data version ${String(entry.data.version)}. ` +
      "Changing code does not change the plugin's data back, so this copy may misread or damage it. " +
      "Restore the plugin's data from a copy first if you have one.";
  }

  private assertManagedRoots(): void {
    if (!this.paths.agentPluginRoots.includes(this.activeRoot)) {
      throw new AppError("invalid_request", "PROMI_PLUGIN_DIRS replaces this Promi's plugin roots, so local plugins are turned off");
    }
  }

  private async dispatch(request: PluginMutation): Promise<PluginMutationResult> {
    this.assertManagedRoots();
    switch (request.action) {
      case "prepare": return this.prepareMutation(request.source);
      case "activate": return this.activateMutation(request.plugin, request);
      case "rollback": return this.rollbackMutation(request.plugin, request);
      case "remove": return this.removeMutation(request.plugin);
      case "restore": return this.restoreMutation(request.plugin, request);
    }
  }

  /** Copy and check `source` into the plugin's `pending` slot. Nothing live changes. */
  private prepareMutation(source: string): PreparedPlugin {
    const sourceRoot = resolve(source);
    if (!existsSync(join(sourceRoot, "plugin.json"))) {
      const compatibility = compatibilityOnlyLayout(sourceRoot);
      throw new AppError(
        "invalid_request",
        compatibility
          ? `${sourceRoot} ${compatibility}`
          : `${sourceRoot} has no plugin.json; prepare one Agent Plugin folder, not a collection of plugins`,
      );
    }
    const files = listFiles(sourceRoot);
    const id = digest(sourceRoot, files);
    const staging = join(this.paths.managedPluginsDir, ".staging", randomUUID());
    try {
      for (const file of files) {
        const target = join(staging, file);
        mkdirSync(dirname(target), { recursive: true });
        copyFileSync(join(sourceRoot, file), target);
      }
      if (digest(staging, listFiles(staging)) !== id || digest(sourceRoot, listFiles(sourceRoot)) !== id) {
        throw new AppError("invalid_request", "Plugin source changed while copying; prepare again");
      }
      const { plugin, warnings, version, dataVersion, stylesheet } = this.validate(staging);
      const record = this.read();
      const entry: LifecycleEntry = record.plugins[plugin] ?? { enabled: false };
      const details = {
        plugin,
        ...(version ? { version } : {}),
        ...(dataVersion !== undefined ? { dataVersion } : {}),
        files: files.length,
        warnings,
      };
      const name = `${plugin}${version ? ` ${version}` : ""}`;
      if (entry.enabled && entry.current?.id === id) {
        // Reinstalling identical content must not use up the rollback copy.
        if (entry.pending) {
          delete entry.pending;
          record.plugins[plugin] = entry;
          this.write(record, plugin);
          this.syncLinks(plugin, entry);
          this.collect(plugin, entry);
        }
        return { ...details, status: "unchanged", message: `${name} is identical to the installed copy; there is nothing to activate.` };
      }
      const destination = this.copyDir(plugin, id);
      this.host.assertMutationCurrent?.(plugin);
      if (!existsSync(destination)) {
        mkdirSync(dirname(destination), { recursive: true });
        this.reviewedWrite?.(); this.reviewedCurrent?.();
        renameSync(staging, destination);
      }
      entry.pending = {
        id,
        preparedAt: new Date().toISOString(),
        source: sourceRoot,
        ...(version ? { version } : {}),
        ...(dataVersion !== undefined ? { dataVersion } : {}),
        ...(stylesheet ? { stylesheet } : {}),
      };
      record.plugins[plugin] = entry;
      this.write(record, plugin);
      this.syncLinks(plugin, entry);
      this.collect(plugin, entry);
      return { ...details, status: "pending", message: `${name} is checked and waiting. Activate it to make it live.` };
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }

  /** Make the pending copy live. The old live copy becomes the single rollback copy. */
  private async activateMutation(plugin: string, options: { acceptDataDowngrade?: boolean } = {}): Promise<PluginActivationResult> {
    const record = this.read();
    const entry = record.plugins[plugin];
    const next = entry?.pending;
    if (!entry || !next || !existsSync(this.copyDir(plugin, next.id))) {
      throw new AppError(
        "not_found",
        entry?.current && !entry.enabled
          ? `Nothing new of ${plugin} is waiting to be activated. It was removed; restore it, or prepare a new copy first.`
          : `Nothing of ${plugin} is waiting to be activated; prepare it first`,
      );
    }
    // Check again: the copy could predate a host API change.
    this.validate(this.copyDir(plugin, next.id));
    const risk = this.dataRisk(plugin, "pending");
    if (risk && options.acceptDataDowngrade !== true) {
      throw new AppError("invalid_request", `${risk} It was not activated; confirm the data risk to activate it anyway.`);
    }
    // Activating content identical to the removed live copy keeps the rollback copy.
    if (entry.current && entry.current.id !== next.id) entry.previous = entry.current;
    entry.current = next;
    delete entry.pending;
    entry.enabled = true;
    const raisesData = next.dataVersion !== undefined && next.dataVersion > (entry.data?.version ?? 0);
    if (next.dataVersion !== undefined && raisesData) {
      entry.data = { version: next.dataVersion, copy: next.id, ...(next.version ? { pluginVersion: next.version } : {}) };
    }
    return this.commit(plugin, record, entry, "activate", raisesData
      ? `It uses plugin data version ${String(next.dataVersion)}. Switching back keeps the newer data format.`
      : risk ? "This version may misread newer plugin data." : undefined);
  }

  /** Swap the live and previous copies. */
  private async rollbackMutation(plugin: string, options: { acceptDataDowngrade?: boolean } = {}): Promise<PluginActivationResult> {
    const record = this.read();
    const entry = record.plugins[plugin];
    if (!entry?.previous || !entry.current) throw new AppError("invalid_request", `${plugin} has no previous copy to roll back to`);
    const risk = this.dataRisk(plugin, "previous");
    if (risk && options.acceptDataDowngrade !== true) {
      throw new AppError("invalid_request", `${risk} It was not rolled back; confirm the data risk to roll back anyway.`);
    }
    [entry.current, entry.previous] = [entry.previous, entry.current];
    entry.enabled = true;
    return this.commit(plugin, record, entry, "rollback", risk ? "This version may misread newer plugin data." : undefined);
  }

  /** Turn the plugin off. Its copies are kept, so restore turns the same copy back on. */
  private async removeMutation(plugin: string): Promise<PluginActivationResult> {
    const record = this.read();
    const entry = record.plugins[plugin];
    if (!entry?.enabled || !entry.current) throw new AppError("not_found", `${plugin} is not an installed local plugin`);
    const name = this.copyName(plugin, entry.current);
    entry.enabled = false;
    await this.apply(plugin, name, entry.current, undefined, record, entry);
    return {
      plugin,
      enabled: false,
      current: entry.current.id,
      ...(entry.previous ? { previous: entry.previous.id } : {}),
      title: `${name} is off`,
      message: `You can turn ${name} back on from Settings → Plugins.`,
    };
  }

  /** Turn a removed plugin's installed copy back on. */
  private async restoreMutation(plugin: string, options: { acceptDataDowngrade?: boolean } = {}): Promise<PluginActivationResult> {
    const record = this.read();
    const entry = record.plugins[plugin];
    if (!entry?.current || entry.enabled) {
      throw new AppError("invalid_request", entry?.enabled ? `${plugin} is already on` : `${plugin} has no installed copy to restore`);
    }
    const risk = this.dataRisk(plugin, "current");
    if (risk && options.acceptDataDowngrade !== true) {
      throw new AppError("invalid_request", `${risk} It was not restored; confirm the data risk to restore it anyway.`);
    }
    entry.enabled = true;
    return this.commit(plugin, record, entry, "restore", risk ? "This version may misread newer plugin data." : undefined);
  }

  /** Publish the record and derived links under the host's drained admission barrier. */
  private async commit(
    plugin: string,
    record: LifecycleRecord,
    entry: LifecycleEntry,
    action: "activate" | "rollback" | "restore",
    dataNote?: string,
  ): Promise<PluginActivationResult> {
    const current = entry.current;
    if (!current) throw new AppError("invalid_request", `${plugin} has no installed copy`);
    const name = this.copyName(plugin, current);
    await this.apply(plugin, name, current, true, record, entry);
    this.collect(plugin, entry);
    const problem = this.host.problem(plugin);
    const title = problem ? `${name} is unavailable` : {
      activate: `${name} is on`,
      rollback: `${name} switched versions`,
      restore: `${name} is back on`,
    }[action];
    const version = current.version ? `version ${current.version}` : undefined;
    const summary = problem ?? (action === "rollback"
      ? `Switched back to ${version ?? "the previous copy"}.`
      : version ? `Version ${current.version} is ready to use.` : "Ready to use.");
    const canvas = !problem && this.host.hasCanvasPanel?.(plugin) ? "Open it from Canvas → +." : undefined;
    return {
      plugin,
      enabled: true,
      current: current.id,
      ...(entry.previous ? { previous: entry.previous.id } : {}),
      title,
      message: [summary, dataNote, canvas].filter(Boolean).join(problem ? "\n\n" : " "),
    };
  }

  private publishSelection(plugin: string, record: LifecycleRecord, entry: LifecycleEntry): void {
    this.write(record, plugin);
    this.syncLinks(plugin, entry);
  }

  private async apply(plugin: string, name: string, copy: PluginCopy, enabled: true | undefined, record: LifecycleRecord, entry: LifecycleEntry): Promise<void> {
    const previous = this.read({ readOnly: true }).plugins[plugin];
    if (!previous) throw new Error("Missing previous plugin selection");
    const versionedName = copy.version ? `${name} ${copy.version}` : name;
    const change = enabled ? `The change to ${versionedName}` : `Turning off ${versionedName}`;
    const applying = { message: `${change} is approved and still pending. Promi needs an idle window to finish applying it.` };
    this.applying.set(plugin, applying);
    this.host.changed?.();
    let selected = false, attempted = false;
    const restoreSelection = () => {
      pluginStage("restore-selection");
      if (!selected) throw new Error("No issued plugin selection to restore");
      // Import may have changed plugin data. Restore the slots without lowering the data fence.
      const written = this.read();
      const data = written.plugins[plugin]?.data;
      const restored = { ...previous, ...(data ? { data } : {}) };
      written.plugins[plugin] = restored;
      const check = this.reviewedCurrent;
      this.reviewedCurrent = undefined;
      try { this.publishSelection(plugin, written, restored); selected = false; }
      finally { this.reviewedCurrent = check; }
    };
    try {
      await this.host.apply(plugin, enabled, () => {
        if (attempted) throw new Error("Plugin selection already published");
        attempted = true;
        pluginStage("selection");
        this.write(record, plugin);
        selected = true;
        this.syncLinks(plugin, entry);
      }, restoreSelection, this.copyDir(plugin, copy.id));
      if (!selected) throw new Error("Plugin host did not publish the selection");
    } catch (error) {
      if (selected) {
        try { restoreSelection(); }
        catch (rollback) { throw new AggregateError([error, rollback], "Could not restore the previous plugin selection"); }
      }
      throw error;
    } finally {
      if (this.applying.get(plugin) === applying) this.applying.delete(plugin);
      this.host.changed?.();
    }
  }

  private validate(root: string): { plugin: string; warnings: string[]; version?: string; dataVersion?: number; stylesheet?: true } {
    const discoveryRoot = join(this.paths.managedPluginsDir, ".staging", `validate-${randomUUID()}`);
    mkdirSync(discoveryRoot, { recursive: true });
    const diagnostics: string[] = [];
    try {
      symlinkSync(root, join(discoveryRoot, "candidate"), "dir");
      const found = discoverAgentPlugins([discoveryRoot], { onDiagnostic: (message) => diagnostics.push(message) });
      const errors = diagnostics.filter((message) => / is invalid| ignores invalid| ignores its contributions| ignores its stylesheet| ignores contribution | ignores duplicate contribution/.test(message));
      const [discovered] = found;
      if (!discovered || errors.length > 0) {
        throw new AppError("invalid_request", `The plugin is invalid: ${(errors.length > 0 ? errors : diagnostics).join("; ") || "plugin.json was not recognized"}`);
      }
      const plugin = discovered.definition.id;
      if (!SAFE_NAME.test(plugin)) throw new AppError("invalid_request", `Plugin name ${plugin} must be lowercase letters, digits, '.', '_' or '-'`);
      if (RESERVED_NAMES.has(plugin)) throw new AppError("invalid_request", `Plugin name ${plugin} is reserved by Promi's plugin storage; choose another name`);
      const owner = this.host.owner(plugin);
      if (owner === "built-in" || (owner && !isWithin(this.paths.managedPluginsDir, owner.root))) {
        throw new AppError("invalid_request", `Another plugin already uses the name ${plugin}`);
      }
      return {
        plugin,
        warnings: diagnostics,
        ...(discovered.version !== undefined ? { version: discovered.version } : {}),
        ...(discovered.dataVersion !== undefined ? { dataVersion: discovered.dataVersion } : {}),
        ...(discovered.stylesheet ? { stylesheet: true as const } : {}),
      };
    } finally {
      rmSync(discoveryRoot, { recursive: true, force: true });
    }
  }

  /** Make every slot link and the discovery link match the record. */
  private syncLinks(plugin: string, entry: LifecycleEntry): void {
    this.host.assertMutationCurrent?.(plugin);
    const pluginDir = join(this.paths.managedPluginsDir, plugin);
    for (const slot of SLOTS) {
      const copy = entry[slot];
      const link = join(pluginDir, slot);
      if (copy && this.ensureCopy(plugin, copy.id)) pointLink(link, join(COPIES, copy.id), this.reviewedCurrent);
      else {
        if (copy) delete entry[slot];
        unlinkIfLink(link, this.reviewedCurrent);
      }
    }
    const discovery = join(this.activeRoot, plugin);
    if (entry.enabled && entry.current) pointLink(discovery, join("..", plugin, "current"), this.reviewedCurrent);
    else unlinkIfLink(discovery, this.reviewedCurrent);
  }

  /** Whether the copy exists, moving it from the version 1/2 location when a migration was interrupted. */
  private ensureCopy(plugin: string, id: string): boolean {
    const destination = this.copyDir(plugin, id);
    if (existsSync(destination)) return true;
    const legacy = join(this.paths.managedPluginsDir, "revisions", plugin, id);
    if (!existsSync(legacy)) return false;
    mkdirSync(dirname(destination), { recursive: true });
    renameSync(legacy, destination);
    return true;
  }

  /** Delete copies no slot points to. Runs only after the change they were replaced by is committed. */
  private collect(plugin: string, entry: LifecycleEntry): void {
    this.host.assertMutationCurrent?.(plugin);
    const directory = join(this.paths.managedPluginsDir, plugin, COPIES);
    if (!existsSync(directory)) return;
    const kept = new Set(SLOTS.flatMap((slot) => {
      const copy = entry[slot];
      return copy ? [copy.id] : [];
    }));
    for (const name of readdirSync(directory)) {
      if (!kept.has(name)) { this.reviewedCurrent?.(); rmSync(join(directory, name), { recursive: true, force: true }); }
    }
  }

  /** After migration, older revisions that no slot kept are no longer needed. */
  private removeLegacyRevisions(record: LifecycleRecord): void {
    const legacy = join(this.paths.managedPluginsDir, "revisions");
    if (!existsSync(legacy)) return;
    for (const plugin of readdirSync(legacy)) {
      if (!record.plugins[plugin]) continue;
      rmSync(join(legacy, plugin), { recursive: true, force: true });
    }
    if (readdirSync(legacy).length === 0) rmSync(legacy, { recursive: true, force: true });
  }

  /** The copy an operation would load or disable, with the digest native code consent checks. */
  loadTarget(plugin: string, action: "activate" | "rollback" | "restore" | "remove"): { id: string; digest: string; name: string; version?: string } | undefined {
    const entry = this.read({ readOnly: true }).plugins[plugin];
    if (action === "remove" && !entry?.enabled) return undefined;
    const copy = action === "activate" ? entry?.pending : action === "rollback" ? entry?.previous : entry?.current;
    if (!copy || !existsSync(this.copyDir(plugin, copy.id))) return undefined;
    return { id: copy.id, digest: sourceDigest(this.copyDir(plugin, copy.id)), name: this.copyName(plugin, copy), ...(copy.version ? { version: copy.version } : {}) };
  }

  private copyName(plugin: string, copy: PluginCopy): string {
    return readAgentPlugin(this.copyDir(plugin, copy.id), "Built by you", () => {})?.definition.name ?? plugin;
  }

  private copyDir(plugin: string, id: string): string {
    return join(this.paths.managedPluginsDir, plugin, COPIES, id);
  }

  private get recordFile(): string {
    return join(this.paths.managedPluginsDir, "lifecycle.json");
  }

  private read({ readOnly = false }: { readOnly?: boolean } = {}): LifecycleRecord {
    if (!existsSync(this.recordFile)) return { version: RECORD_VERSION, plugins: {} };
    const document: unknown = JSON.parse(readFileSync(this.recordFile, "utf8"));
    refuseNewerStore(document, RECORD_VERSION, this.recordFile);
    const legacy = legacyRecordSchema.safeParse(document);
    return legacy.success ? this.migrate(legacy.data, readOnly) : recordSchema.parse(document);
  }

  /**
   * Version 1/2 to 3: keep the live revision as `current` and its predecessor as `previous` (a
   * removed plugin keeps its last live revision, turned off). The old record is backed up first.
   * Copies move lazily in `ensureCopy`, so an interrupted migration finishes on the next start.
   */
  private migrate(legacy: z.infer<typeof legacyRecordSchema>, readOnly: boolean): LifecycleRecord {
    const record: LifecycleRecord = { version: RECORD_VERSION, plugins: {} };
    for (const [plugin, old] of Object.entries(legacy.plugins)) {
      const find = (id: string | undefined) => id ? old.revisions.find((revision) => revision.id === id) : undefined;
      const current = find(old.active ?? old.previous);
      const previous = old.active ? find(old.previous) : undefined;
      const pluginVersion = find(old.data?.revision)?.version;
      record.plugins[plugin] = {
        enabled: old.active !== undefined && current !== undefined,
        ...(current ? { current } : {}),
        ...(previous && previous.id !== current?.id ? { previous } : {}),
        ...(old.data ? { data: { version: old.data.version, copy: old.data.revision, ...(pluginVersion ? { pluginVersion } : {}) } } : {}),
      };
    }
    if (readOnly) return record;
    this.host.assertMutationCurrent?.();
    const backup = join(this.paths.managedPluginsDir, `lifecycle.v${String(legacy.version)}.backup.json`);
    if (!existsSync(backup)) copyFileSync(this.recordFile, backup);
    this.write(record);
    for (const [plugin, entry] of Object.entries(record.plugins)) this.syncLinks(plugin, entry);
    this.write(record);
    this.removeLegacyRevisions(record);
    return record;
  }

  private write(record: LifecycleRecord, plugin?: string): void {
    this.host.assertMutationCurrent?.(plugin);
    record.version = RECORD_VERSION;
    // Preserve legacy migration DATA shape until the first native reviewed publication.
    if (this.reviewedWrite !== undefined || record.revision !== undefined) {
      const prior = record.revision ?? 0;
      if (!Number.isSafeInteger(prior) || prior >= Number.MAX_SAFE_INTEGER) throw new Error("Plugin lifecycle revision exhausted");
      record.revision = prior + 1;
    }
    mkdirSync(this.paths.managedPluginsDir, { recursive: true });
    const temporary = `${this.recordFile}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600, flag: "wx" });
      // Last check is AFTER writing the temporary, immediately before authoritative rename.
      this.reviewedWrite?.(); this.reviewedCurrent?.();
      renameSync(temporary, this.recordFile);
      this.reviewedWrite = undefined;
    } finally { rmSync(temporary, { force: true }); }
  }
}

function label(copy: PluginCopy): string {
  return copy.version ?? `copy ${copy.id.slice(0, 8)}`;
}

/** Point `link` at `target` (relative to the link's folder) with one atomic rename. */
function pointLink(link: string, target: string, assertCurrent?: () => void): void {
  mkdirSync(dirname(link), { recursive: true });
  const temporary = join(dirname(link), `.${randomUUID()}.link`);
  symlinkSync(target, temporary, "dir");
  // rename(2) replaces the old link atomically, so discovery sees either copy, never neither.
  try { assertCurrent?.(); renameSync(temporary, link); }
  finally { rmSync(temporary, { force: true }); }
}

function listFiles(root: string): string[] {
  const files: string[] = [];
  let bytes = 0;
  const visit = (directory: string): void => {
    for (const name of readdirSync(directory).sort()) {
      if (SKIPPED.has(name)) continue;
      const path = join(directory, name);
      const stat = lstatSync(path);
      const relativePath = relative(root, path);
      if (stat.isSymbolicLink()) {
        throw new AppError("invalid_request", `${relativePath} is a symbolic link; an installed plugin must be self-contained`);
      }
      if (stat.isDirectory()) {
        visit(path);
      } else if (stat.isFile()) {
        files.push(relativePath);
        bytes += stat.size;
        if (files.length > MAX_FILES || bytes > MAX_BYTES) {
          throw new AppError("invalid_request", `The plugin is larger than ${String(MAX_FILES)} files or ${String(MAX_BYTES / 1024 / 1024)} MB`);
        }
      }
    }
  };
  visit(root);
  return files;
}

function digest(root: string, files: readonly string[]): string {
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(file.split(sep).join("/"));
    hash.update("\0");
    hash.update(createHash("sha256").update(readFileSync(join(root, file))).digest());
  }
  return hash.digest("hex").slice(0, 16);
}

function isWithin(parent: string, child: string): boolean {
  const path = relative(resolve(parent), resolve(child));
  return path === "" || (!path.startsWith("..") && !path.startsWith(sep) && path !== "..");
}

function unlinkIfLink(path: string, assertCurrent?: () => void): void {
  try {
    if (lstatSync(path).isSymbolicLink()) { assertCurrent?.(); unlinkSync(path); }
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
}
