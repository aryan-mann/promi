import { getPiGlobalConfigPath } from "pi-mcp-adapter/config";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AppPaths } from "@promi/config";
import { canonical, type PromiRuntime } from "@promi/runtime";
import { mcpJson } from "@promi/runtime/plugins";
import type { CredentialVault } from "../../vault/store.js";
import type { PrivateCredentialSlots } from "../../vault/private-slots.js";
import type { NativePrivateAuthority } from "../../vault/private-authority.js";
import { NativeConnections } from "./connections.js";
import { nativeMcpStatus } from "./connections-state.js";
import type { NativeRootCallAuthority } from "../product-tools/root-call-authority.js";
import type { NativeSubagents } from "../subagents/subagents.js";
import type { NativeHostOperations } from "../product-tools/host-operations.js";
import type { NativePromiService } from "../../chats/service.js";
import type { SessionStore } from "../../chats/session-store.js";
import type { TrustedDirectories } from "../../filesystem/trusted-directories.js";
import type { InteractionBroker } from "../../state/interaction-broker.js";
import { rowIdentity } from "../product-tools/state.js";

import { AppError } from "../../transport/errors.js";
import { NativeMcpApps } from "./apps.js";
import type { NativePluginRuntimeResources } from "../plugins/runtime-resources.js";
import type { AppStateService } from "../../state/app-state.js";

export function createNativeApplicationConnections(o: {
  vault: CredentialVault; paths: AppPaths; runtime: PromiRuntime; privateAuthority: NativePrivateAuthority;
  roots: NativeRootCallAuthority; children: NativeSubagents; slots: PrivateCredentialSlots;
  activity: AppStateService; interactions: InteractionBroker; hostOperations: NativeHostOperations; service: NativePromiService;
  store: SessionStore; trustedDirectories: TrustedDirectories;
  withIdleRebind(publish: () => Promise<void>): Promise<void>; ready(): boolean; changed(): void;
  pluginResources?: NativePluginRuntimeResources;
}) {
  let stopping = false, terminal = false, disposed = false;
  // The user's own servers, as last seen, and which exact definitions they turned on in Settings.
  const userServers = new Map<string, string>();
  const approvals = new ConnectionApprovals(join(o.paths.root, "connection-approvals.json"));
  const enabled = () => !disposed && getPiGlobalConfigPath() === o.paths.mcpFile && !process.env.MCP_OAUTH_DIR?.trim();
  const apps = new NativeMcpApps(o.activity, o.store);
  const connections = new NativeConnections({ vault: o.vault, apps, paths: o.paths, runtime: o.runtime,
    authority: o.privateAuthority, roots: o.roots, children: o.children, interactions: o.interactions, slots: o.slots, hostOperations: o.hostOperations,
    appTool: (chat, extension, tool, args, check, signal) => o.service.lifecycle.fresh(async () => {
      check();
      const row = o.store.get(chat);
      if (!row) throw new AppError("not_found", "This app view has ended.");
      await o.service.awaitNativeTarget(chat);
      const conversation = await o.runtime.conversation(chat);
      check();
      return o.hostOperations.mcpAppTool(conversation, chat, rowIdentity(row), extension, tool, args, check, signal);
    }, "MCP app request"),
    publish: mutation => terminal ? Promise.resolve().then(mutation) : stopping ? o.runtime.engine.closed.then(() => { mutation(); }) : o.withIdleRebind(async () => { mutation(); }),
    approve: async (server, definition, projectFile, guard) => {
      if (!o.ready() || !enabled()) throw new Error("Connection approval unavailable");
      const row = o.store.profile(); if (!row) throw new Error("Main Chat unavailable");
      const trusted = !projectFile || o.trustedDirectories.policy(row.id, () => o.store.get(row.id)?.trustedDirectories ?? [], o.paths.workspaceDir).resolveTrustedPath(projectFile) === projectFile;
      guard.assertCurrent();
      const digest = definitionDigest(definition, projectFile);
      userServers.set(server, digest);
      return trusted && approvals.has(server, digest);
    },
    connect: work => o.service.lifecycle.fresh(async () => {
      if (!enabled() || !o.ready()) throw new Error("Connection ingress unavailable");
      const row = o.store.profile();
      if (!row) throw new Error("Original connection source unavailable");
      const identity = rowIdentity(row), guard = new AbortController();
      const check = () => {
        guard.signal.throwIfAborted(); const current = o.store.get(row.id);
        if (!enabled() || !o.ready() || o.store.profile()?.id !== row.id || !current || rowIdentity(current) !== identity) throw new Error("Original connection ingress changed");
      };
      try {
        check(); await o.service.awaitNativeTarget(row.id); check();
        const conversation = await o.runtime.conversation(row.id); check();
        return await o.hostOperations.run(conversation, row.id, identity, async (task, ctx) => {
          await o.roots.proveRoot(task.taskId, task.conversationId, task.models, ctx);
          await o.privateAuthority.beforePrivateUse(task.taskId, task.models);
          check(); return work();
        }, check, guard.signal);
      } finally { guard.abort(); }
    }, "MCP connection"), enabled, changed: o.changed,
    ...(o.pluginResources ? { pluginServers: () => ({ servers: o.pluginResources!.mcpServers(), isEnabled: server => o.pluginResources!.isMcpServerEnabled(server) }) } : {}),
  });
  return {
    apps,
    settings: () => connections.snapshot().map(({ server, plugin, switchable, status, tools, error, revision, pending, retryAt }) => ({ name: server, revision, pending, retryAt, ...(plugin ? { plugin } : {}), ...(switchable ? { switchable } : {}), status, ...(status === "failed" && error ? { error } : {}), toolCount: tools, signIn: connections.signInStatus(server), oauthSignOut: connections.signOutRevision(server) })),
    /** Turn a server on or off in Settings, then reconnect. Turning one on approves its exact definition. */
    async setServerEnabled(name: string, on: boolean, revision?: string, background = false) {
      if (!o.ready() || !enabled()) throw new Error("Connection profile unavailable");
      const work = connections.changeEnabled(name, on, revision, plugin => {
        if (plugin) {
          if (!o.pluginResources) throw new Error("Connection unavailable");
          o.pluginResources.setMcpServerEnabled(name, on);
          return;
        }
        const digest = userServers.get(name);
        if (!digest) throw new AppError("not_found", "Unknown connection. Reload, then try again.");
        if (on) approvals.add(name, digest);
        else approvals.remove(name);
      });
      if (!background) await work;
      return { enabled: on };
    },
    vaultUnlocked: () => { if (!stopping && o.ready() && enabled()) connections.vaultUnlocked(); },
    reconnect: connections.reconnect.bind(connections),
    signOut: connections.signOut.bind(connections),
    updateSignIn: connections.updateSignIn.bind(connections),
    offerSignIn: connections.offerSignIn.bind(connections),
    status: () => mcpJson(nativeMcpStatus(connections)),
    reload: async () => {
      if (!o.ready() || !enabled()) throw new Error("Connection profile unavailable");
      await connections.reload();
    },
    reloadServer: async (name: string, options?: { forceProbe?: boolean }) => {
      if (!o.ready() || !enabled()) throw new Error("Connection profile unavailable");
      await connections.reloadServer(name, options);
    },
    revoke: () => connections.revoke(),
    retireForShutdown() { stopping = true; connections.revoke(); },
    async disposeAfterRuntime() {
      await o.runtime.engine.closed; terminal = true; disposed = true;
      await connections.close();
    },
  };
}
export type NativeApplicationConnections = ReturnType<typeof createNativeApplicationConnections>;

const definitionDigest = (definition: unknown, projectFile: string | undefined) => createHash("sha256").update(canonical({ definition, projectFile: projectFile ?? null } as never)).digest("hex");

/** Connections the user turned on in Settings, each pinned to its exact definition. */
class ConnectionApprovals {
  private readonly servers = new Map<string, string>();
  constructor(private readonly file: string) {
    try {
      const value = JSON.parse(readFileSync(file, "utf8")) as { version?: unknown; servers?: unknown };
      if (value.version === 1 && value.servers && typeof value.servers === "object")
        for (const [name, digest] of Object.entries(value.servers)) if (typeof digest === "string") this.servers.set(name, digest);
    } catch { /* Missing or unreadable: none turned on yet. */ }
  }
  has(name: string, digest: string) { return this.servers.get(name) === digest; }
  add(name: string, digest: string) { if (!this.has(name, digest)) { this.servers.set(name, digest); this.save(); } }
  remove(name: string) { if (this.servers.delete(name)) this.save(); }
  private save() {
    mkdirSync(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify({ version: 1, servers: Object.fromEntries(this.servers) }, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, this.file);
  }
}
