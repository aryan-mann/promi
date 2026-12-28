import { pluginErrorReason, pluginFailure, pluginProgress, pluginStage } from "../operation-diagnostics.js";
import { settingsPluginActivation } from "../code-consent.js";
import { PluginIdleWindowTimeout, PluginPublicationDeferred, PUBLICATION_DRAIN_MS } from "../../product-tools/platform-publication.js";
import { assertNativePublicationQuiescence, type NativePublicationQuiescence } from "../../product-tools/publication-quiescence-proof.js";
import { preferenceChange } from "./activation.js";
import type { PluginPreference, PluginState, PluginUpdate } from "@promi/protocol";
import type { Harness } from "@promi/runtime/plugins";
import { assertOutsideNativeTask } from "@promi/runtime";
import { PluginMutationBusy, RejectedLocalPluginCopy } from "./constants.js";
import { isBrowserOnly } from "./helpers.js";
import { PluginManagerPublication } from "./publication.js";

/** Saved plugin changes: Settings updates, local-copy applies, mutation reservations and teardown. */
export abstract class PluginManagerMutations extends PluginManagerPublication {
  settingsTarget(id: string) {
    const candidate = this.candidate(id);
    const { identity } = candidate.declaration ? this.nativeIdentity(candidate) : this.resourceIdentity(candidate.plugin);
    return { plugin: id, identity };
  }
  /** Save first. Rebind unchanged native entry points independently of other
   * chats; queue actual registry/resource changes behind the drained barrier. */
  async update(id: string, update: PluginUpdate, { waitForApply = false } = {}): Promise<PluginState> {
    assertOutsideNativeTask("Updating plugin settings");
    if (this.options.mode === "disabled") throw new Error("Plugins are disabled in pluginless v1; no action was performed");
    if (this.closed) throw new Error("Plugin host closed");
    while (this.reservationReleased) await this.reservationReleased;
    if (this.closed) throw new Error("Plugin host closed");
    const c = this.candidate(id);
    const validated = update.configuration === undefined ? undefined : this.validateConfigurationUpdate(id, update.configuration);
    const wasEnabled = this.isEnabled(id);
    const hot = update.preference !== undefined && !validated && isBrowserOnly(c) && !this.reloadNeeded.has(id);
    const browserSource = hot && update.preference !== "disabled" ? this.describeResourceSource(c.plugin) : undefined;
    if (update.preference !== undefined) {
      const { override, pinSettingsConsent } = preferenceChange(c, update.preference);
      let approval: { root: string; digest: string; commit: () => void } | undefined;
      const toggle = settingsPluginActivation.getStore();
      if (typeof toggle === "object" && (toggle.plugin !== id || toggle.identity !== this.settingsTarget(id).identity)) {
        throw new Error("The plugin changed during approval; review it again");
      }
      if (pinSettingsConsent && (toggle === id || typeof toggle === "object")) {
        const { root, digest: content, identity } = this.nativeIdentity(c);
        let commit: (() => void) | undefined;
        const consent = this.options.consent?.({ plugin: id, root, digest: content, identity, epoch: 0, revision: identity }, save => { commit = save; });
        if ((typeof consent === "boolean" ? consent : await consent) && commit) {
          approval = { root, digest: content, commit };
        }
        if (this.closed || this.mutationReserved || this.candidates.get(id) !== c) throw new Error("The plugin changed; review it again");
      }
      this.config.setPluginOverride(id, override);
      // A second toggle before the queued apply must not revive a retired page grant.
      if (override === false) this.resourceSources.delete(id);
      this.pendingToggleConsent.delete(id);
      if (approval) this.pendingToggleConsent.set(id, approval);
    }
    if (hot) {
      if (browserSource && this.plan(c).eligible) this.resourceSources.set(id, browserSource);
      else this.resourceSources.delete(id);
      this.publish();
      return this.snapshot().find(p => p.id === id)!;
    }
    if (validated) this.config.setPluginConfiguration(id, validated);
    if (update.preference !== undefined || validated) pluginProgress("saved");
    this.failures.delete(id);
    this.applyErrors.delete(id);
    const loaded = this.loaded.get(id);
    const admitted = this.options.withSettingsAdmission, plan = this.plan(c);
    if (admitted && !this.pendingMutations && !this.mutationReserved && !this.reloadNeeded.has(id)
      && !this.pendingApplyIds.has(id) && loaded && (wasEnabled || loaded.dormant)
      && this.canRebindSettings(c, loaded, !wasEnabled || !plan.eligible)) {
      if (!plan.wanted || this.isEnabled(id)) {
        if (!plan.wanted) loaded.dormant = true;
        // A disabled source is fenced synchronously. Leave only its inert
        // registration until a safe Reload can uninstall it.
        this.publish();
        return this.snapshot().find(p => p.id === id)!;
      }
      const requested = this.configSlice(id);
      let applied = false;
      try {
        await settingsPluginActivation.exit(() => admitted(() => this.enqueue(async () => {
          if (this.configSlice(id) !== requested) throw new Error("Plugin settings changed");
          applied = await this.rebindSettings(c, loaded);
        })));
      } catch {
        const message = "Plugin settings were saved but couldn’t be applied. Reload resources to retry.";
        this.applyErrors.set(id, message);
        this.publish();
        throw new Error(message);
      }
      if (applied) {
        this.publish();
        const state = this.snapshot().find(p => p.id === id)!;
        if (!state.enabled || this.configSlice(id) !== requested || this.loaded.get(id)?.source === loaded.source) throw new Error("The plugin changed while applying settings.");
        return state;
      }
    }
    // Editing configuration of an off/unloaded plugin does not touch any live runtime.
    if (update.preference === undefined && validated && !loaded && !this.resourceSources.has(id)
      && !this.plan(c).eligible && !this.reloadNeeded.has(id)) {
      this.publish();
      return this.snapshot().find(p => p.id === id)!;
    }
    const preferenceOnly = !waitForApply && update.preference !== undefined && validated === undefined;
    if (preferenceOnly) this.reloadNeeded.add(id);
    this.pendingApplyIds.add(id);
    const applied = settingsPluginActivation.exit(() => this.scheduleApply(preferenceOnly));
    if (waitForApply) await applied;
    const state = this.snapshot().find(p => p.id === id)!;
    if (waitForApply) {
      if (state.status === "unavailable") throw new Error(state.message ?? "Plugin is unavailable.");
      if (state.status === "installing" || (update.preference !== undefined && state.preference !== update.preference) ||
          (validated && Object.entries(validated).some(([name, value]) => state.configuration[name] !== value))) {
        throw new Error("Another change replaced these plugin settings.");
      }
    }
    return state;
  }
  protected scheduleApply(preferenceOnly: boolean): Promise<void> {
    this.settingsRequestRevision++;
    if (this.queuedApply) { this.queuedPreferenceOnly &&= preferenceOnly; this.publish(); return this.queuedApply; }
    this.queuedPreferenceOnly = preferenceOnly;
    // A bounded batch window before taking the serial lane. Only an explicit
    // pre-publication deferral can retry; a mutation or reconcile failure cannot.
    const applied = new Promise<void>(resolve => setTimeout(resolve, 120)).then(async () => {
      let lastRevision = this.settingsRequestRevision;
      let deadline = performance.now() + PUBLICATION_DRAIN_MS;
      for (;;) {
        while (this.reservationReleased) await this.reservationReleased;
        let deferred = false;
        const requested = this.settingsRequestRevision;
        if (requested !== lastRevision) {
          lastRevision = requested;
          deadline = performance.now() + PUBLICATION_DRAIN_MS;
        }
        try {
          await this.enqueue(async () => {
            if (this.queuedPreferenceOnly && this.reloadNeeded.size === 0) return; // A Reload already applied it.
            this.applying = true;
            try { await this.reconcile({ onlyIfIdle: true }, true); }
            catch (error) {
              if (error instanceof PluginPublicationDeferred) { deferred = true; return; }
              pluginFailure(pluginErrorReason(error)); throw error;
            }
            finally { this.applying = false; }
          });
        } catch (error) {
          if (this.mutationReserved && performance.now() < deadline) {
            await new Promise<void>(resolve => setTimeout(resolve, 250));
            continue;
          }
          throw error;
        }
        if (!deferred && requested === this.settingsRequestRevision) {
          for (const appliedId of this.pendingApplyIds) this.applyErrors.delete(appliedId);
          this.pendingApplyIds.clear();
          this.queuedApply = undefined;
          return;
        }
        if (!deferred) continue;
        if (performance.now() >= deadline) {
          if (!this.queuedPreferenceOnly) throw new PluginIdleWindowTimeout("Plugin settings were saved but have not applied. Use Reload resources when Promi is idle.");
          pluginProgress("deferred");
          this.pendingApplyIds.clear();
          return;
        }
        // Let chat and managed operations acquire admission while we wait.
        await new Promise<void>(resolve => setTimeout(resolve, 250));
      }
    }).finally(() => { if (this.queuedApply === applied) this.queuedApply = undefined; });
    this.queuedApply = applied;
    this.publish();
    void applied.catch((error: unknown) => {
      const message = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").slice(0, 300);
      const targets = this.pendingApplyIds.size ? [...this.pendingApplyIds] : [...this.reloadNeeded];
      for (const target of targets) this.applyErrors.set(target, message);
      this.pendingApplyIds.clear();
      this.options.onDiagnostic?.(`Plugin change not applied: ${message}`);
    }).finally(() => this.publish());
    return applied;
  }
  setPreference(id: string, preference: PluginPreference): Promise<PluginState> { return this.update(id, { preference }); }
  /** Resolves once every saved change has been applied (or failed; see the plugin's problem). */
  whenApplied(): Promise<void> { assertOutsideNativeTask("Waiting for plugin settings to apply"); return this.queuedApply ?? this.serial; }
  /** Resolves once no plugin publication is queued, running or reserved. It never reserves one. */
  async whenSettled(): Promise<void> {
    while (!this.closed && (this.mutationReserved || this.pendingMutations || this.queuedApply)) {
      await (this.reservationReleased ?? this.queuedApply ?? this.serial).catch(() => {});
    }
  }

  /** Wire only to PluginLifecycle's host.apply, under its matching reserveMutation lease. */
  async applyLocalPlugin(id: string, enabled: true | undefined, publishSelection: () => void, restoreSelection: () => void, copyRoot?: string): Promise<void> {
    assertOutsideNativeTask("Applying a local plugin");
    if (this.options.mode === "disabled") throw new Error("Plugins are disabled in pluginless v1; no action was performed");
    const previous = this.config.snapshot().value.plugins.overrides[id];
    // Do not touch conversation bindings for a change confined to browser surfaces.
    const browser = copyRoot ? this.browserSelection(id, copyRoot) : undefined;
    if (browser) {
      const old = this.candidates.get(id);
      publishSelection();
      const selected = this.discover().get(id);
      if (enabled ? !selected || !isBrowserOnly(selected) || selected.plugin.root !== browser.plugin.root
        : !old || old.plugin.root !== browser.plugin.root || selected !== undefined) {
        throw new Error("The prepared browser plugin is not the selected source");
      }
      const source = enabled ? this.describeResourceSource(browser.plugin) : undefined;
      this.config.setPluginOverride(id, enabled);
      if (enabled && selected && source) {
        this.resourceSources.set(id, source);
        this.candidates.set(id, selected);
      } else {
        this.resourceSources.delete(id);
        this.candidates.delete(id);
      }
      this.failures.delete(id);
      this.publish();
      return;
    }
    const previousRoot = this.isEnabled(id) ? this.candidates.get(id)?.plugin.root : undefined;
    let saved = false, rejected: string | undefined;
    try {
      await this.options.withIdleRebind(async () => {
        if (this.closed) throw new Error("Plugin host closed");
        publishSelection();
        await this.enqueue(async () => {
          this.config.setPluginOverride(id, enabled);
          saved = true;
          pluginStage("plugin-load");
          await this.reconcile(undefined, true);
          if (!enabled || this.isEnabled(id)) return;

          pluginFailure("candidate-rejected");
          // A refused candidate is a plugin failure, not proof that the host
          // must stay paused. Restore selection and rebind under this SAME
          // publication lease before reporting failure to the requesting chat.
          restoreSelection();
          this.config.setPluginOverride(id, previous);
          saved = false;
          await this.reconcile(undefined, true);
          const restored = previousRoot !== undefined && this.candidates.get(id)?.plugin.root === previousRoot && this.isEnabled(id);
          rejected = restored
            ? "The new plugin copy could not load. The previous copy is still available."
            : "This plugin copy could not load. Promi left it off instead of using the failed copy.";
        }, true);
      });
    } catch (error) {
      if (saved) {
        try { this.config.setPluginOverride(id, previous); }
        catch (rollback) { throw new AggregateError([error, rollback], "Could not restore the previous plugin preference"); }
      }
      throw error;
    }
    // Never throw a recovered candidate failure inside the publication barrier.
    if (rejected) throw new RejectedLocalPluginCopy(rejected);
  }
  assertMutationAvailable(_id?: string): void {
    if (this.options.mode === "disabled") throw new Error("Plugins are disabled in pluginless v1; no action was performed");
    if (this.closed) throw new Error("Plugin host closed");
    if (this.mutationReserved || this.pendingMutations) {
      pluginFailure("mutation-in-progress");
      throw new PluginMutationBusy("Plugin publication is already in progress");
    }
  }
  reserveMutation(_id?: string): () => void {
    this.assertMutationAvailable(); this.mutationReserved = true; this.mutationEpoch++;
    let finish!: () => void;
    this.reservationReleased = new Promise<void>(resolve => { finish = resolve; });
    let released = false;
    return () => {
      if (released) return;
      released = true; this.mutationReserved = false; this.reservationReleased = undefined; finish();
    };
  }
  async reserveQueuedMutation(id: string): Promise<() => void> {
    assertOutsideNativeTask("Waiting to apply a plugin change");
    // Do not join the manager's serial apply queue while holding a reservation:
    // a managed host.apply needs to enqueue its own reconciliation under that lease.
    while (!this.closed && (this.mutationReserved || this.pendingMutations)) {
      await (this.reservationReleased ?? this.serial);
    }
    return this.reserveMutation(id);
  }
  reconcileAutomatic(): Promise<void> { return this.reloadPlugins(); }
  reloadPlugins(retainUnchanged = false): Promise<void> { return this.enqueue(() => this.reconcile(undefined, retainUnchanged)); }

  /** Host-only terminal teardown. The actual SAME Harness's closed promise is the
   * execution-drain proof. No graph snapshot, idle flag or caller metadata can replace it.
   * Live close/reload retain their normal publication barrier. */
  async disposeAfterRuntime(harness: Harness): Promise<void> {
    assertOutsideNativeTask("Disposing plugins after native tasks finish");
    if (!this.harness || harness !== this.harness) throw new Error("Plugin teardown requires its bound Harness");
    await harness.closed;
    this.closed = true;
    await this.serial;
    this.hostGrants.clear();
    for (const loaded of this.loaded.values()) await this.retire(loaded);
    this.loaded.clear(); this.resourceSources.clear();
    for (const source of this.publicationSources) source.abort();
    this.publicationSources.clear(); this.publish(); this.listeners.clear();
  }
  close(): Promise<void> {
    assertOutsideNativeTask("Closing the plugin host");
    const dispose = async (quiescence?: NativePublicationQuiescence) => {
      const check = () => {
        if (quiescence) {
          const runtime = this.options.publicationRuntime;
          if (!runtime || runtime.engine !== this.harness) throw new Error("Original plugin publication runtime missing");
          assertNativePublicationQuiescence(quiescence, runtime);
        }
      };
      check(); this.closed = true; this.hostGrants.clear();
      for (const l of this.loaded.values()) { await this.retire(l, quiescence); check(); }
      check(); this.loaded.clear(); this.resourceSources.clear(); this.publish(); this.listeners.clear(); check();
    };
    if (this.options.mode === "disabled") {
      // No publication was ever permitted. Teardown must not call the deliberately
      // unavailable rebind/mutation path, or hide another owner's startup failure.
      if (this.loaded.size) return Promise.reject(new Error("Disabled plugin host has unexpected active code"));
      return this.serial.then(() => dispose());
    }
    return this.enqueue(async () => this.options.withIdleRebind(dispose));
  }
}
