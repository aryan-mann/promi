import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { createHash, randomUUID } from "node:crypto";
import { UnauthorizedError, SdkHttpError } from "@modelcontextprotocol/client";
import { CallToolResultSchema, ReadResourceResultSchema, ToolSchema } from "@modelcontextprotocol/core";
import { getConfigDiscoveryPaths, getMcpDiscoverySummary, loadMcpConfigWithSources } from "pi-mcp-adapter/config";
import { createToolSelectorCandidateIndex, getToolNameCandidates, isServerDisabled, isToolAllowed, matchesToolPattern, resolveToolPrefix,
  type McpListenState, type ServerEntry } from "pi-mcp-adapter/types";
import type { AppPaths } from "@promi/config";
import type { JsonObject, NestedToolExecutionResult, ToolRegistration } from "@promi/runtime/native";
import type { CoreSettingsState, McpSignInRequest } from "@promi/protocol";
import { assertOutsideNativeTask, startBackgroundPublication, type PromiRuntime } from "@promi/runtime";
import { createNativeSdk2McpSource, defineExtension, mcpObject, type Extension } from "@promi/runtime/plugins";
import type { NativePrivateAuthority, NativeSourceGuard } from "../../vault/private-authority.js";
import type { NativeRootCallAuthority } from "../product-tools/root-call-authority.js";
import type { NativeSubagents } from "../subagents/subagents.js";
import type { PrivateCredentialSlots } from "../../vault/private-slots.js";
import { NativeMcpCallAuthority } from "./call-authority.js";
import type { CredentialVault } from "../../vault/store.js";
import { McpVaultStores } from "./oauth-vault.js";
import { loadAdapter, type Manager } from "./adapter.js";
import { McpAuthHintCache, mcpDefinitionDigest } from "./auth-hints.js";
import { NativeMcpElicitation } from "./elicitation.js";
import { NativeMcpSignIn } from "./sign-in.js";
import { pinNativeMcpFiles } from "./source-pin.js";
import type { InteractionBroker } from "../../state/interaction-broker.js";

import { measurePerformance } from "../../lifecycle/performance.js";
import { PluginIdleWindowTimeout, PUBLICATION_DRAIN_MS } from "../product-tools/platform-publication.js";
import { AppError } from "../../transport/errors.js";
import type { NativeHostOperations } from "../product-tools/host-operations.js";
import type { NativeMcpApps } from "./apps.js";
import type { PluginMcpServer } from "../plugins/runtime-resources.js";

// Like plugin startup, allow a busy workspace time to drain. Renew only the
// pre-mutation wait, releasing the shared publication lane between windows.
const CONNECTION_PUBLICATION_WINDOWS = Math.ceil(15 * 60_000 / PUBLICATION_DRAIN_MS);
const sortedTools = (tools: readonly { name: string }[] | undefined) => tools && [...tools].sort((a, b) => a.name.localeCompare(b.name));
export const nativeMcpNamespace = (name: string) => `s${createHash("sha256").update(name).digest("hex").slice(0, 15)}`;
type ConnectionRow = NonNullable<CoreSettingsState["connections"]>[number];
const failureMessages = {
  start: "Promi couldn’t start the connection.",
  vault: "Set up or unlock Vault in Settings → Access & safety → Vault. Promi will retry automatically.",
  storage: "Promi couldn’t read this sign-in from Vault. Check Vault before reconnecting.",
  session: "Promi couldn’t establish a session with the service.",
  confirmation: "Promi couldn’t confirm the connection result.",
  incomplete: "The service did not finish connecting.",
  catalogue: "Promi couldn’t load the service’s tools and resources.",
  publication: "Promi couldn’t make the service’s tools available.",
  busy: "Promi was busy. Retry after active replies and background tasks finish.",
  refresh: "Could not update this connection. Reload resources to retry.",
};
type FailureStage = keyof typeof failureMessages;
type State = {
  server: string;
  revision: string;
  pending?: ConnectionRow["pending"];
  retryAt?: number;
  plugin?: string;
  switchable?: boolean;
  status: ConnectionRow["status"];
  tools: number;
  resources: number;
  listenState: McpListenState;
  catalogStale: boolean;
  error?: string;
  failureStage?: FailureStage;
};
function failConnection(state: State, stage: FailureStage) {
  state.status = "failed";
  state.failureStage = stage;
  state.error = failureMessages[stage];
}
export interface NativeConnectionsOptions {
  vault: CredentialVault; paths: AppPaths; runtime: PromiRuntime; authority: NativePrivateAuthority;
  roots: NativeRootCallAuthority; children: NativeSubagents; interactions: InteractionBroker; slots: PrivateCredentialSlots;
  apps: NativeMcpApps; hostOperations: NativeHostOperations;
  appTool(chat: string, extension: Extension, tool: ToolRegistration, args: JsonObject, check: () => void, signal: AbortSignal): Promise<NestedToolExecutionResult>;
  publish(work: () => void): Promise<void>;
  /** Whether the user turned this exact definition on in Settings. Never prompts. */
  approve(server: string, definition: ServerEntry, projectFile: string | undefined, guard: NativeSourceGuard): Promise<boolean>;
  connect<T>(work: () => Promise<T>): Promise<T>;
  enabled(): boolean;
  changed(): void;
  /** MCP servers enabled plugins bring, and whether the user turned each exact definition on. */
  pluginServers?(): { servers: ReadonlyMap<string, PluginMcpServer>; isEnabled(server: PluginMcpServer): boolean };
}

/**
 * When to reconnect servers that announced a catalogue change: shortly after the announcement,
 * at most `limit` times per server in `windowMs` so a server that keeps announcing changes can't
 * loop, and then once more when its window reopens so a revoked server isn't left offline.
 */
export class ServerRefreshes {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly history = new Map<string, number[]>();
  constructor(private readonly run: (server: string) => void,
    private readonly limits: { readonly delayMs: number; readonly windowMs: number; readonly limit: number } = { delayMs: 2_000, windowMs: 300_000, limit: 3 }) {}
  cancel(server: string) {
    clearTimeout(this.timers.get(server));
    this.timers.delete(server);
  }
  schedule(server: string): number | undefined {
    if (this.timers.has(server)) return;
    const now = Date.now(), recent = this.recent(server, now);
    const delay = recent.length < this.limits.limit ? this.limits.delayMs : Math.max(this.limits.delayMs, recent[0]! + this.limits.windowMs - Date.now());
    const timer = setTimeout(() => {
      this.timers.delete(server);
      const now = Date.now();
      this.history.set(server, [...this.recent(server, now), now]);
      this.run(server);
    }, delay);
    timer.unref?.();
    this.timers.set(server, timer);
    return now + delay;
  }
  /** Pending refreshes only; the budget survives so reopening everything can't reset a loop. */
  cancelAll(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }
  private recent(server: string, now: number): number[] {
    const recent = (this.history.get(server) ?? []).filter(at => now - at < this.limits.windowMs);
    this.history.set(server, recent);
    return recent;
  }
}

async function runConnectionWorkers<T>(items: readonly T[], run: (item: T) => Promise<void>) {
  const queue = items.values();
  const worker = async () => {
    for (const item of queue) await run(item);
  };
  const results = await Promise.allSettled(Array.from({ length: Math.min(3, items.length) }, worker));
  for (const result of results) if (result.status === "rejected") throw result.reason;
}

export class NativeConnections {
  private readonly callers: NativeMcpCallAuthority;
  private readonly authHints?: McpAuthHintCache;
  private manager?: Manager;
  private shutdownOAuth?: () => Promise<void>;
  private generation = new AbortController();
  private readonly states = new Map<string, State>();
  private readonly oauthSignOuts = new Map<string, { revision: string; run(): Promise<void> }>();
  private readonly signIns = new Map<string, NativeMcpSignIn>();
  private readonly extensions = new Map<string, readonly Extension[]>();
  private serial: Promise<void> = Promise.resolve();
  private closed = false;
  private readonly refreshes = new ServerRefreshes(server => startBackgroundPublication(() => this.refresh(server), () => {},
    () => console.error("[promi] MCP connection refresh failed")));
  private refreshServer?: (name: string, options?: { forceProbe?: boolean }) => Promise<void>;
  private assertInventory?: () => void;
  private reconcileServers?: () => Promise<void>;
  private revokeServer?: (name: string) => void;
  private readonly operations = new Map<string, Promise<void>>();
  private readonly publications: { apply(): void; resolve(): void; reject(error: unknown): void; source?: AbortSignal }[] = [];

  /** Handshakes finish outside maintenance. Share one drain and rebind for a burst of ready results. */
  private publish(apply: () => void, source?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      this.publications.push({ apply, resolve, reject, source });
      if (this.publications.length === 1) setTimeout(() => { void this.publishReady(); }, 12);
    });
  }

  private async publishReady() {
    let batch: typeof this.publications | undefined;
    for (let window = 1; ; window++) {
      try {
        await measurePerformance("mcp.publish", () => this.o.publish(() => {
          // Include arrivals during the wait. Once the mutation starts, new
          // arrivals own a separate batch and this one must never be replayed.
          batch = this.publications.splice(0);
          for (const item of batch) item.apply();
        }));
        for (const item of batch ?? []) item.resolve();
        return;
      } catch (error) {
        if (!batch && error instanceof PluginIdleWindowTimeout && !this.closed && window < CONNECTION_PUBLICATION_WINDOWS) {
          // A turned-off or replaced connection must not wait behind other
          // services for another window. Its guard already revoked access.
          for (let i = this.publications.length - 1; i >= 0; i--) {
            const item = this.publications[i]!;
            if (item.source?.aborted) { this.publications.splice(i, 1); item.reject(error); }
          }
          if (this.publications.some(item => item.source)) continue;
        }
        for (const item of batch ?? this.publications.splice(0)) item.reject(error);
        return;
      }
    }
  }

  private current(name: string, revision?: string) {
    assertOutsideNativeTask("Updating a connection");
    const state = this.states.get(name);
    if (this.closed || !this.assertInventory || !state || (revision !== undefined && state.revision !== revision)) {
      throw new Error("Connection changed. Reload resources and try again.");
    }
    this.assertInventory();
    return state;
  }

  changeEnabled(name: string, on: boolean, revision: string | undefined, save: (plugin: boolean) => void) {
    const state = this.current(name, revision);
    if (!state.switchable || (state.pending && on)) throw new Error("Connection unavailable.");
    if (!state.pending && on === (state.status !== "disabled")) return Promise.resolve();
    save(!!state.plugin);
    if (!on) this.revokeServer?.(name);
    return this.refresh(name, !on, undefined, on);
  }

  reconnect(name: string, revision: string) {
    const state = this.current(name, revision);
    if (state.pending || state.status === "disabled" || state.status === "blocked" || this.signInStatus(name) === "pending") {
      throw new Error("Connection unavailable.");
    }
    void this.refresh(name, false, undefined, true);
  }

  /** Incrementally reload a single configured server without tearing down unrelated connections.
   * Falls back to a full reload if the inventory has changed or hasn't opened yet. */
  async reloadServer(name: string, options?: { forceProbe?: boolean }): Promise<void> {
    assertOutsideNativeTask("Reloading a connection");
    if (this.closed) return;
    let canRefresh = false;
    try {
      if (this.assertInventory && this.refreshServer && this.states.has(name)) {
        this.assertInventory();
        canRefresh = true;
      }
    } catch { /* inventory changed; fall back to full restart */ }
    if (canRefresh) {
      await this.refresh(name, false, undefined, options?.forceProbe ?? true);
      return;
    }
    await this.restart();
  }

  constructor(private readonly o: NativeConnectionsOptions) {
    this.callers = new NativeMcpCallAuthority(o);
    if (o.paths?.cacheDir) this.authHints = new McpAuthHintCache(join(o.paths.cacheDir, "mcp-auth-hints.json"));
  }
  snapshot() { return [...this.states.values()].sort((a, b) => a.server.localeCompare(b.server)); }

  signOutRevision(name: string) { return this.oauthSignOuts.get(name)?.revision; }
  async signOut(name: string, revision: string) {
    assertOutsideNativeTask("Signing out of a connection");
    const target = this.oauthSignOuts.get(name);
    if (!target || target.revision !== revision) throw new Error("This connection changed. Refresh and try again.");
    if (this.current(name).pending) throw new Error("Connection is busy");
    let cleared = false;
    await this.refresh(name, false, async () => { await target.run(); cleared = true; });
    if (!cleared) throw new Error("This connection changed. Refresh and try again.");
    return { status: "finished" as const };
  }

  signInStatus(name: string) { return this.states.get(name)?.status === "needs-auth" ? this.signIns.get(name)?.status() : undefined; }
  async updateSignIn(name: string, input: McpSignInRequest) {
    const signIn = this.signIns.get(name);
    if (!signIn || this.states.get(name)?.status !== "needs-auth") throw new Error("Service sign-in unavailable.");
    return signIn.update(input);
  }

  offerSignIn(name: string, chatId: string, assertChat: () => void, report: (id: string, title: string, message: string) => void | Promise<void>) {
    const signIn = this.signIns.get(name);
    if (!signIn || this.states.get(name)?.status !== "needs-auth" || signIn.status() === "pending") throw new Error("Service sign-in is not available");
    // The card pins its original controller and exact connection generation, not just a display name.
    const scope = randomUUID();
    const assertCurrent = () => {
      assertChat(); signIn.signal.throwIfAborted();
      if (this.signIns.get(name) !== signIn) throw new Error("Service sign-in changed");
    };
    const card = this.o.interactions.actions.offer({ sessionId: chatId, title: `Sign in to ${name}`, buttonLabel: "Sign in",
      description: "Sign in to this connection. Promi will only see whether it worked.",
      signal: signIn.signal, assertCurrent,
      signIn: { server: name, request: input => signIn.update(input, scope) },
      run: signal => {
        if (this.states.get(name)?.status !== "needs-auth") throw new Error("Service sign-in is no longer needed");
        return signIn.claimCard(scope, signal);
      },
    });
    void card.completed.then(async status => {
      try { assertChat(); } catch { return; }
      if (status === "completed") await report(card.id, "Service connected", `${name} is connected.`);
      else if (status === "failed" || status === "interrupted") await report(card.id, "Sign-in did not finish", `Check ${name} before retrying.`);
    }).catch(() => {});
    return { status: "offered" as const, id: card.id };
  }

  revoke() { this.generation.abort(); }
  private async clear() {
    this.assertInventory = undefined;
    this.revokeServer = undefined;
    this.reconcileServers = undefined;
    this.refreshServer = undefined; this.refreshes.cancelAll();
    await Promise.allSettled(this.operations.values());
    const retire = () => {
      this.revoke();
      for (const extension of [...this.extensions.values()].flat()) {
        if (this.o.runtime.pluginBindings().registry.snapshot().extension(extension.name) === extension)
          this.o.runtime.uninstall(extension);
      }
      this.extensions.clear();
    };
    if (this.manager || this.extensions.size) await this.o.publish(retire);
    else retire();
    try { await this.manager?.closeAll(); } finally { await this.shutdownOAuth?.(); }
    this.shutdownOAuth = undefined;
    this.manager = undefined;
    this.states.clear();
    this.signIns.clear();
    this.oauthSignOuts.clear();
  }

  vaultUnlocked() {
    // Unlock can race initial startup or an individual reconnect. Wait for those
    // attempts to settle, and never replay a tool call or restart other services.
    startBackgroundPublication(async () => {
      await this.serial;
      await Promise.allSettled(this.operations.values());
      if (this.closed || this.generation.signal.aborted) return;
      const waiting = this.snapshot().filter(s => s.status === "failed" && s.failureStage === "vault");
      await runConnectionWorkers(waiting, async state => {
        if (this.states.get(state.server) === state && !state.pending && state.failureStage === "vault") await this.refresh(state.server);
      });
    }, () => {}, () => console.error("[promi] MCP Vault reconnect failed"));
  }

  reload() { return this.restart(); }

  private restart() {
    assertOutsideNativeTask("Reloading connections");
    const work = this.serial.then(async () => {
      if (this.assertInventory && !this.closed) {
        let current = false;
        try { this.assertInventory(); current = true; } catch { /* replace stale sources below */ }
        if (current) {
          await this.reconcileServers?.();
          return;
        }
      }
      // Ordinary reload drains admitted work before retiring its generation.
      await this.clear();
      if (this.closed) return;
      try { await this.open(); }
      catch (error) {
        console.error("[promi] MCP connections reload failed");
        await this.clear();
        const reason = error instanceof Error && error.message.startsWith("MCP configuration ") ? `: ${error.message}` : "";
        throw new Error(`Could not reload MCP connections${reason}`);
      }
      finally { this.o.changed(); }
    });
    this.serial = work.catch(() => {});
    return work;
  }

  private async open() {
    const { paths, runtime } = this.o;
    const generation = this.generation = new AbortController();
    const check = () => {
      generation.signal.throwIfAborted();
      if (!this.o.enabled()) throw new Error("Connection profile unavailable");
    };
    const pluginServers = this.o.pluginServers?.();
    const pluginFiles = [...new Set([...(pluginServers?.servers.values() ?? [])].map(server => server.file))];
    // The discovery summary lists every import *candidate*, including other
    // apps' frequently rewritten settings. Only pin host files actually used
    // by automatic discovery or an explicit imports list.
    const discover = (imports: readonly string[] = []) => {
      const summary = getMcpDiscoverySummary(paths.mcpFile, paths.workspaceDir, { includeHostConfigs: true });
      const hosts = summary.hostConfigs.filter(p => p.active || imports.includes(p.kind));
      return [...new Set([paths.mcpFile, ...getConfigDiscoveryPaths(paths.mcpFile, paths.workspaceDir).map(p => p.path),
        ...hosts.map(p => p.path), ...pluginFiles])].sort();
    };
    // Use the first pass only as a hint. Never authorize or connect using an
    // unpinned definition; check the authoritative read's source set again.
    const files = discover(loadMcpConfigWithSources(paths.mcpFile, paths.workspaceDir).config.imports);
    const configGuard = pinNativeMcpFiles(files, [generation.signal], check);
    const { config, projectServers } = loadMcpConfigWithSources(paths.mcpFile, paths.workspaceDir);
    configGuard.assertCurrent();
    if (!isDeepStrictEqual(files, discover(config.imports))) throw new Error("MCP discovery changed");
    const adapter = await loadAdapter();
    const manager = this.manager = new adapter.McpServerManager(paths.workspaceDir);
    const pages = new adapter.UiResourceHandler(manager);
    const stores = new McpVaultStores();
    const oauthRuntime = adapter.flow.createOAuthRuntime(configGuard.signal);
    this.shutdownOAuth = () => adapter.flow.shutdownOAuth(oauthRuntime);
    const elicitation = config.settings?.elicitation === false ? undefined : new NativeMcpElicitation(manager, this.o.interactions);
    manager.setOAuthRuntime(oauthRuntime);
    manager.setAuthStorageOptions(stores.manager);
    configGuard.assertCurrent();
    manager.setRuntimeSignal(configGuard.signal);
    manager.setDefaultRequestTimeoutMs(config.settings?.requestTimeoutMs);
    const sources = new Map<string, NativeSourceGuard>();
    const retry = (name: string) => {
      const state = this.states.get(name);
      if (!state || generation.signal.aborted) return;
      const retryAt = this.refreshes.schedule(name);
      if (retryAt) { state.retryAt = retryAt; this.o.changed(); }
    };
    // A changed catalogue retires that server's tools, then reconnects only it (see ServerRefreshes).
    // Some gateways announce a tools change after every connect without changing anything; ignore those.
    const retireForRefresh = (name: string) => {
      const guard = sources.get(name);
      if (!guard || guard.signal.aborted) return;
      try { stores.prepareRefresh(name); }
      catch { stores.cancelRefresh(name); } // A changed source cannot transfer its login.
      finally { guard.dispose(); }
    };
    const published = new Map<string, unknown>();
    manager.setMetadataListChangedListener((name, reason) => {
      if (!this.extensions.has(name)) return;
      if (reason === "tools-list-changed" && published.has(name) && isDeepStrictEqual(sortedTools(manager.getConnection(name)?.tools), published.get(name))) return;
      retireForRefresh(name); retry(name);
    });
    manager.setConnectionReplacedListener(async name => {
      const wasPublished = this.extensions.has(name);
      if (wasPublished) { retireForRefresh(name); retry(name); }
      else sources.get(name)?.dispose();
    });

    // The user's own configuration wins over a plugin server of the same name.
    const entries = new Map<string, { definition: ServerEntry; fromPlugin?: PluginMcpServer }>(Object.entries(config.mcpServers).map(([name, definition]) => [name, { definition }]));
    for (const [name, server] of pluginServers?.servers ?? []) if (!entries.has(name)) entries.set(name, { definition: server.definition as ServerEntry, fromPlugin: server });
    type Approved = { name: string; definition: ServerEntry; state: State; guard: NativeSourceGuard; pinSource: () => NativeSourceGuard };
    const prepare = async (name: string): Promise<Approved | undefined> => {
      const { definition, fromPlugin } = entries.get(name)!;
      const state: State = { revision: randomUUID(), server: name, ...(fromPlugin ? { plugin: fromPlugin.plugin } : {}), switchable: fromPlugin ? true : !isServerDisabled(definition), status: "not-connected", tools: 0, resources: 0, listenState: "not-listening", catalogStale: false };
      this.states.set(name, state);
      // A plugin's server stays off until the user turns this exact definition on in Settings.
      if (fromPlugin ? !pluginServers?.isEnabled(fromPlugin) : isServerDisabled(definition)) { state.status = "disabled"; return; }
      // A saved Vault selection must never fall back to the adapter's ordinary authentication.
      const slot = `mcp:${createHash("sha256").update(JSON.stringify([fromPlugin?.file ?? paths.mcpFile, name])).digest("hex")}`;
      if (Object.hasOwn(definition, "hostCredential") || this.o.slots.selected(slot)) { state.status = "blocked"; delete state.switchable; return; }
      const oauthCurrent = adapter.captureOAuthAuthority(name);
      const projectFile = projectServers.get(name)?.path;
      const pinSource = () => pinNativeMcpFiles(projectFile ? [projectFile] : [], [configGuard.signal, this.o.slots.signal(slot)], () => { configGuard.assertCurrent(); oauthCurrent(); });
      const guard = pinSource();
      sources.set(name, guard);
      guard.signal.addEventListener("abort", () => {
        state.status = "not-connected"; state.tools = 0; state.resources = 0; state.catalogStale = true;
        void manager.close(name).catch(() => {});
        const extensions = this.extensions.get(name);
        if (extensions && this.refreshServer) startBackgroundPublication(() => this.publish(() => {
          if (this.extensions.get(name) !== extensions) return;
          for (const extension of extensions) {
            if (runtime.pluginBindings().registry.snapshot().extension(extension.name) === extension) runtime.uninstall(extension);
          }
          this.extensions.delete(name);
        }), () => {}, () => {});
        this.o.changed();
      }, { once: true });
      try {
        // Turning a server on in Settings is the approval, pinned to its definition. Until then it's off.
        if (!fromPlugin && !await this.o.approve(name, definition, projectFile, guard)) { state.status = "disabled"; return; }
      } catch { failConnection(state, "start"); return; }
      state.pending = "connecting";
      return { name, definition, state, guard, pinSource };
    };
    const connect = async ({ name, definition, state, guard, pinSource }: Approved, { forceProbe = false }: { forceProbe?: boolean } = {}) => {
      // The host task can replace an adapter exception with a generic failed receipt.
      // Track progress per attempt; never print a route, service stderr or exception text.
      let failure: FailureStage = "start";
      const usesOAuth = adapter.flow.supportsOAuth(definition);
      const interactiveOAuth = usesOAuth &&
        !(definition.oauth && definition.oauth.grantType === "client_credentials");
      let oauth: Awaited<ReturnType<McpVaultStores["bind"]>> | undefined;
      const locked = () => {
        if (guard.signal.aborted) return;
        guard.dispose();
        this.signIns.delete(name);
        failConnection(state, "vault");
        this.o.changed();
      };
      let checkSignOut = interactiveOAuth;
      const defDigest = interactiveOAuth ? mcpDefinitionDigest(definition) : undefined;
      let probed = false;
      const connectApproved = async () => {
        guard.assertCurrent();
        const route = await measurePerformance("mcp.handshake", () => this.o.connect(async () => {
          guard.assertCurrent();
          if (usesOAuth && !oauth) {
            const url = adapter.resolveServerUrl(definition);
            if (!url || !/^https?:$/u.test(new URL(url).protocol) || definition.command || definition.socket) throw new Error(failureMessages[failure]);
            failure = "storage";
            const plugin = entries.get(name)?.fromPlugin;
            const source = [projectServers.get(name)?.path ?? paths.mcpFile, plugin?.file, plugin?.digest, definition];
            oauth = await stores.bind(this.o.vault, name, url, source, guard, configGuard, pinSource, locked);
            if ((definition.auth === "oauth" || !interactiveOAuth) && !oauth.available()) {
              return { status: "vault" } as const;
            }
          }
          // The SDK can attempt dynamic registration on a 401, before it returns
          // needs-auth. For explicit browser OAuth, let Sign in own that first
          // registration. For implicit OAuth, skip a known unauthenticated
          // handshake only when this exact Vault scope has no saved login.
          if (oauth && interactiveOAuth && (definition.auth === "oauth" ||
            (!forceProbe && defDigest && this.authHints?.hasNeedsAuth(name, defDigest, oauth.url)))) {
            checkSignOut = false;
            failure = "storage";
            const login = adapter.loginStatus(name, oauth.url, oauth.storage);
            guard.assertCurrent();
            if (login === "unavailable") throw new Error(failureMessages[failure]);
            checkSignOut = login !== "missing";
            if (login === "missing" || (definition.auth === "oauth" && login !== "saved")) {
              failure = "confirmation";
              return { status: "needs-auth" } as const;
            }
          }
          failure = "session";
          probed = true;
          const result = await manager.connect(name, { ...definition, roots: false }, guard.signal);
          failure = "confirmation";
          return result;
        }));
        guard.assertCurrent();
        if (route.status !== "connected") {
          if (route.status === "vault") failConnection(state, "vault");
          else if (route.status === "needs-auth") state.status = "needs-auth";
          else failConnection(state, "incomplete");
          return;
        }
        failure = "catalogue";
        oauth?.rejectLoginEcho([route.tools, route.resources, route.prompts]);
        // Inspect before normalization: the runtime can spill large results to disk.
        const checked = async <T>(pending: Promise<T>) => {
          const value = await pending;
          guard.assertCurrent();
          oauth?.rejectLoginEcho(value);
          return value;
        };
        const prefix = resolveToolPrefix(definition, config.settings?.toolPrefix);
        const candidates = createToolSelectorCandidateIndex(new Set(route.tools.flatMap(t => [...getToolNameCandidates(t.name, name, prefix)])));
        const tools = route.tools.filter(tool => isToolAllowed(tool.name, name, prefix, definition.includeTools, definition.excludeTools, candidates))
          .map(tool => ToolSchema.parse(tool)).filter(tool => tool.execution?.taskSupport !== "required" &&
            (adapter.visibility.isUiToolVisibleToModel(adapter.visibility.extractUiToolVisibility(tool._meta)) ||
             adapter.visibility.isUiToolCallableByApp(adapter.visibility.extractUiToolVisibility(tool._meta))));
        const modelTools = new Set(tools.filter(tool => adapter.visibility.isUiToolVisibleToModel(adapter.visibility.extractUiToolVisibility(tool._meta))).map(tool => tool.name));
        const appTools = new Set(tools.filter(tool => adapter.visibility.isUiToolCallableByApp(adapter.visibility.extractUiToolVisibility(tool._meta))).map(tool => tool.name));
        const serverResources = definition.exposeResources !== false && route.resources.length > 0;;
        const withElicitation = elicitation?.bind(name, route, guard.dispose);
        const native = createNativeSdk2McpSource({ id: nativeMcpNamespace(name), client: route.client, tools,
          prompts: route.prompts, resourceCatalogue: route.resources, resources: definition.exposeResources !== false,
          signal: guard.signal, assertCurrent: guard.assertCurrent, taskSignal: api => this.o.authority.assertTask(api.taskId, api.models),
          invoke: async (api, ctx, work) => {
            const owner = await this.callers.prove(api, ctx);
            await this.o.authority.beforePrivateUse(api.taskId, api.models);
            await oauth?.beforeUse(owner.interactive && !owner.unattended);
            guard.assertCurrent(); owner.assertCurrent();
            const result = withElicitation && owner.interactive && !owner.unattended
              ? await withElicitation({ chatId: owner.chatId,
                signal: AbortSignal.any([guard.signal, this.o.authority.assertTask(api.taskId, api.models), ...(ctx.abortSignal ? [ctx.abortSignal] : [])]),
                check: () => { guard.assertCurrent(); owner.assertCurrent(); },
                assertSafe: async value => { oauth?.rejectLoginEcho(value); await this.o.authority.assertSafe(api.taskId, value); },
              }, work)
              : await work();
            guard.assertCurrent(); owner.assertCurrent();
            return result;
          },
          call: (params, signal) => checked(withElicitation
            ? adapter.callToolPausingForElicitation(route.client, params, manager.getRequestOptions(name, signal))
            : route.client.callTool(params, manager.getRequestOptions(name, signal))),
          retainCanvasResult: async (api) => Boolean((await this.o.hostOperations.privateAttendance(api.taskId))?.fromMcpApp),
          preparePresentation: async (tool, args, result, api, ctx) => {
            if (definition.openUi === false) return undefined;
            const uri = adapter.ui.getToolUiResourceUri(tool);
            if (!uri) return undefined;
            const owner = await this.callers.prove(api, ctx);
            if (!owner.interactive || owner.unattended || owner.fromMcpApp) return undefined;
            const data = { arguments: args, result: mcpObject(result, 32 * 1024 * 1024) };
            await this.o.authority.assertSafe(api.taskId, data);
            guard.assertCurrent(); owner.assertCurrent();
            const chatId = owner.chatId;
            const assertChatCurrent = this.o.apps.captureChatGuard(chatId);
            return async (offerSignal: AbortSignal) => {
              const signal = AbortSignal.any([guard.signal, offerSignal]);
              const check = () => { signal.throwIfAborted(); guard.assertCurrent(); assertChatCurrent(); };
              try {
                check();
                const reply = await this.o.interactions.request({ kind: "confirm", sessionId: chatId,
                  title: `Open ${name} app?`, message: "Show this service’s interactive page in your canvas and share this tool call’s input and result with it." }, signal);
                if (reply.status !== "submitted" || !reply.confirmed) return;
                check();
                const page = await checked(pages.readUiResource(name, uri, { signal }));
                if (page.uri !== uri || page.mimeType?.toLowerCase().replace(/\s/g, "") !== adapter.ui.RESOURCE_MIME_TYPE ||
                  Buffer.byteLength(page.html) > 2 * 1024 * 1024) throw new Error("Unsupported MCP App resource");
                check();
                this.o.apps.present(chatId, name, tool.name, page.html, data, guard, serverResources, async (request, current, signal) => {
                  const original = request.method === "tools/call" ? request.name : undefined;
                  const callable = request.method === "tools/call"
                    ? appTools.has(request.name) && native.nativeName(request.name)
                    : serverResources && route.resources.some(resource => resource.uri === request.uri) && `mcp__${nativeMcpNamespace(name)}__resources_read`;
                  const extension = original !== undefined && !modelTools.has(original) ? appExtension : modelExtension;
                  const selected = callable ? extension.tools?.find(tool => tool.name === callable) : undefined;
                  if (!selected) throw new AppError("not_found", "This app cannot use that tool or resource.");
                  const args = mcpObject(request.method === "tools/call" ? request.arguments ?? {} : { uri: request.uri });
                  const outcome = await this.o.appTool(chatId, extension, selected, args, current, signal);
                  const details = outcome.details;
                  const result = details && typeof details === "object" && !Array.isArray(details) ? details.mcp : undefined;
                  if (result === undefined) throw new AppError("invalid_request", "The app request was denied or its result could not be delivered.");
                  return request.method === "tools/call" ? CallToolResultSchema.parse(result) : ReadResourceResultSchema.parse(result);
                });
              } catch {
                // Opening a view is optional. The tool has already executed and its result is still valid.
                if (!guard.signal.aborted && !offerSignal.aborted) this.o.apps.reportUnavailable();
              }
            };
          },
          getPrompt: (prompt, args, signal) => checked(manager.getPrompt(name, prompt, args, signal)),
          read: (uri, signal) => checked(manager.readResource(name, uri, signal)),
          list: (cursor, signal) => checked(route.client.listResources(cursor ? { cursor } : {}, manager.getRequestOptions(name, signal))),
        });
        const approval = definition.approveTools ?? config.settings?.approveTools;
        const requiresApproval = (original: (typeof tools)[number]) => {
          if (Array.isArray(approval)) return matchesToolPattern(getToolNameCandidates(original.name, name, prefix), approval);
          if (approval === "destructive") return original.annotations?.readOnlyHint !== true && original.annotations?.destructiveHint !== false;
          return approval !== false && approval !== undefined;
        };
        const bindings = runtime.pluginBindings();
        const wrap = (extensionName: string, toolsToWrap: NonNullable<Extension["tools"]>) => {
          let registration: ReturnType<PromiRuntime["captureHostRegistration"]>;
          const extension = defineExtension({ name: extensionName, tools: toolsToWrap.map(tool => bindings.secure({ ...tool,
            execute: async (args, api, ctx) => {
              const pin = this.o.authority.retainSource(api.taskId, `native-mcp:${name}`, signal => {
                const current = () => { signal.throwIfAborted(); registration.assertCurrent(); guard.assertCurrent(); };
                return { signal: AbortSignal.any([signal, registration.signal, guard.signal]), assertCurrent: current,
                  assertFresh: async () => { current(); await guard.assertFresh(); }, dispose() {} };
              });
              pin.assertCurrent();
              const original = tools.find(t => t.name === native.originalName(tool.name));
              if (original && requiresApproval(original)) {
                const caller = await this.callers.prove(api, ctx);
                if (!caller.interactive || caller.unattended) throw new Error("MCP tool requires human approval");
                const reply = await this.o.interactions.request({ kind: "confirm", sessionId: caller.chatId, title: `Allow ${name} / ${original.name}?`,
                  message: "Allow this MCP tool call?", details: { label: "Arguments", content: JSON.stringify(args), format: "json" } },
                  AbortSignal.any([guard.signal, this.o.authority.assertTask(api.taskId, api.models), ...(ctx.abortSignal ? [ctx.abortSignal] : [])]));
                guard.assertCurrent(); caller.assertCurrent();
                if (reply.status !== "submitted" || !reply.confirmed) throw new Error("MCP tool approval denied");
              }
              const result = await tool.execute(args, api, ctx);
              if ((await this.o.hostOperations.privateAttendance(api.taskId))?.fromMcpApp) {
                await this.o.authority.assertSafe(api.taskId, result.details);
              }
              pin.assertCurrent();
              return result;
            },
          })) });
          return { extension, install() {
            runtime.install(extension);
            registration = runtime.captureHostRegistration(extension.name, extension);
          } };
        };
        const visibleToModel = (tool: NonNullable<Extension["tools"]>[number]) => {
          const original = native.originalName(tool.name);
          return original === undefined || modelTools.has(original);
        };
        const registrations = native.extension.tools ?? [];
        const model = wrap(native.extension.name, registrations.filter(visibleToModel));
        const app = wrap(`promi.mcp-app.${nativeMcpNamespace(name)}`, registrations.filter(tool => !visibleToModel(tool)));
        const { extension: modelExtension } = model, { extension: appExtension } = app;
        const sources = appExtension.tools?.length ? [model, app] : [model];
        failure = "publication";
        state.pending = "publishing"; this.o.changed();
        await this.publish(() => {
          // A user may have disabled this source while publication waited for idle.
          try { guard.assertCurrent(); } catch { return; }
          // A refresh may publish before the retired connection's own removal has run.
          for (const stale of this.extensions.get(name) ?? []) {
            if (runtime.pluginBindings().registry.snapshot().extension(stale.name) === stale) runtime.uninstall(stale);
          }
          this.extensions.set(name, sources.map(source => source.extension));
          for (const source of sources) source.install();
        }, guard.signal);
        guard.assertCurrent();
        // A failed handshake or failed publication must never keep credentials after idle lock.
        try { await oauth?.retainAuthorizedLogin(); }
        catch (error) {
          if (!guard.signal.aborted) { guard.dispose(); failConnection(state, "storage"); this.o.changed(); }
          throw error;
        }
        guard.assertCurrent();
        published.set(name, sortedTools(route.tools));
        state.status = "connected"; state.tools = modelTools.size; state.resources = route.resources.length; state.listenState = route.listenState;
        this.authHints?.clear(name);
      };
      try {
        await connectApproved();
      } catch (error) {
        await manager.close(name).catch(() => {});
        if (guard.signal.aborted) return;
        if (error instanceof UnauthorizedError || (error instanceof SdkHttpError && error.status === 401)) {
          state.status = "needs-auth";
        } else {
          failConnection(state, error instanceof PluginIdleWindowTimeout ? "busy" : failure);
          console.error("[promi] MCP connection failed:", state.error);
        }
      }
      if (!oauth || guard.signal.aborted || state.failureStage === "vault") return;
      const credentials = oauth;
      if (state.status === "needs-auth" && !credentials.available()) { locked(); return; }
      const authStorageOptions = credentials.storage;
      if (probed && state.status === "needs-auth" && defDigest) {
        this.authHints?.recordNeedsAuth(name, defDigest, credentials.url);
      }
      const registerSignOut = () => {
        this.oauthSignOuts.set(name, { revision: randomUUID(), run: async () => {
          guard.assertCurrent();
          this.oauthSignOuts.delete(name);
          // Retire the connection and pending sign-in before clearing saved OAuth credentials.
          await credentials.signOut(storage => adapter.flow.removeAuth(name, { authStorageOptions: storage, runtime: oauthRuntime, signal: configGuard.signal }));
        } });
      };
      guard.signal.addEventListener("abort", () => this.oauthSignOuts.delete(name), { once: true });
      if (checkSignOut && !guard.signal.aborted) {
        const available = async () => {
          const status = await adapter.flow.getAuthStatus(name, { authStorageOptions, runtime: oauthRuntime, signal: guard.signal });
          guard.assertCurrent();
          if (status === "not_authenticated") return;
          registerSignOut();
        };
        try { await available(); } catch { /* Authentication management is optional; leave the connection status intact. */ }
      }
      if (state.status === "needs-auth" && interactiveOAuth && !guard.signal.aborted) {
        const url = adapter.resolveServerUrl(definition);
        if (!url || url !== credentials.url) { delete state.pending; this.o.changed(); return; }
        const assertUrl = () => {
          if (adapter.resolveServerUrl(definition) !== url) throw new Error("Connection URL changed.");
        };
        this.signIns.set(name, new NativeMcpSignIn(guard, async hooks => {
          assertUrl();
          await credentials.beforeUse(true);
          const result = await adapter.flow.authenticate(name, url, definition, { ...hooks, authStorageOptions: credentials.signIn(hooks.signal), runtime: oauthRuntime });
          if (result !== "authenticated") throw new Error("Sign-in incomplete.");
        }, async signal => {
          assertUrl();
          signal.throwIfAborted();
          signal.addEventListener("abort", guard.dispose, { once: true });
          try { await connectApproved(); }
          finally { signal.removeEventListener("abort", guard.dispose); delete state.pending; }
          if (state.status !== "connected") throw new Error("Service did not accept sign-in.");
          this.authHints?.clear(name);
          const status = await adapter.flow.getAuthStatus(name, { authStorageOptions, runtime: oauthRuntime, signal: guard.signal }).catch(() => "not_authenticated");
          if (status !== "not_authenticated" && !guard.signal.aborted) registerSignOut();
        }, this.o.changed));
      }
      delete state.pending;
      this.o.changed();
    };
    const approved: Approved[] = [];
    for (const name of entries.keys()) { const server = await prepare(name); if (server) approved.push(server); }
    // Publish the full inventory, including off servers, before any network
    // handshake. An existing slow connection must not hide a new definition.
    this.o.changed();
    const sameInventory = () => {
      configGuard.assertCurrent();
      if (!isDeepStrictEqual(files, discover(config.imports)) || !isDeepStrictEqual(pluginServers?.servers, this.o.pluginServers?.().servers)) {
        throw new Error("Connection definitions changed. Reload resources.");
      }
    };
    this.reconcileServers = async () => {
      const changed: string[] = [];
      for (const [name, { fromPlugin, definition }] of entries) {
        const state = this.states.get(name), guard = sources.get(name);
        if (!state || state.pending || state.status === "blocked" || !state.switchable) continue;
        if (state.status === "failed" || state.status === "not-connected") {
          changed.push(name);
          continue;
        }
        const approved = fromPlugin ? pluginServers?.isEnabled(fromPlugin)
          : guard && await this.o.approve(name, definition, projectServers.get(name)?.path, guard);
        if (approved !== (state.status !== "disabled")) changed.push(name);
      }
      await runConnectionWorkers(changed, name => this.refresh(name));
    };
    this.assertInventory = sameInventory;
    this.revokeServer = name => { stores.cancelRefresh(name); sources.get(name)?.dispose(); };
    this.refreshServer = async (name, refreshOptions) => {
      let pending = stores.pendingRefresh(name);
      try {
        sameInventory();
        if (!entries.has(name)) throw new Error("MCP server is no longer configured");
        retireForRefresh(name);
        pending = stores.pendingRefresh(name);
        this.signIns.delete(name);
        await manager.close(name).catch(() => {});
        sameInventory();
        const server = await prepare(name);
        this.o.changed();
        if (server) await connect(server, refreshOptions);
      } finally {
        // Do not release a later handoff if this server announced another change.
        pending?.dispose();
      }
    };
    // Limit concurrent host operations, including on startup with many approved services.
    await runConnectionWorkers(approved, async server => {
      if (server.guard.signal.aborted || this.states.get(server.name) !== server.state) return;
      const work = connect(server);
      this.operations.set(server.name, work);
      try { await work; }
      finally {
        delete server.state.pending;
        if (this.operations.get(server.name) === work) this.operations.delete(server.name);
      }
    });
  }

  /** A later disable revokes the source immediately and waits only for its own previous operation. */
  private refresh(name: string, disable = false, before?: () => Promise<void>, forceProbe = false): Promise<void> {
    const refresh = this.refreshServer, state = this.states.get(name);
    if (this.closed || !refresh || !state) return Promise.resolve();
    const previous = this.operations.get(name);
    if (previous && !disable) return previous;
    this.refreshes.cancel(name);
    delete state.retryAt;
    state.revision = randomUUID();
    state.pending = disable ? "disconnecting" : "connecting";
    this.o.changed();
    const work = Promise.resolve(previous).catch(() => {}).then(async () => {
      if (this.closed || this.refreshServer !== refresh) return;
      if (before) await before();
      await refresh(name, { forceProbe });
    }).catch(error => {
      if (this.states.get(name) === state && !before) {
        failConnection(state, "refresh");
      }
      throw error;
    }).finally(() => {
      if (this.operations.get(name) === work) {
        this.operations.delete(name);
        const row = this.states.get(name);
        if (row) delete row.pending;
        this.o.changed();
      }
    });
    this.operations.set(name, work);
    // Background Settings actions expose their result through the revisioned row.
    void work.catch(() => {});
    return work;
  }

  async close() {
    assertOutsideNativeTask("Closing connections");
    this.closed = true; this.refreshes.cancelAll(); this.revoke(); await this.serial; await this.clear();
  }
}
