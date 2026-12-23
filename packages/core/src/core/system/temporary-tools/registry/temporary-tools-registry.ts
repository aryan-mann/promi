import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import {
  publishTemporaryToolsHost,
  type TemporaryToolApprover,
  type TemporaryToolCallOptions,
  type TemporaryToolCallOutcome,
  type TemporaryToolChildGrant,
  type TemporaryToolGrantSpec,
  type TemporaryToolServerSummary,
  type TemporaryToolsHost,
  type TemporaryToolStartRequest,
} from "../host.js";
import { DEFAULT_IDLE_CHECK_MS, DEFAULT_IDLE_STOP_MS } from "./constants.js";
import { chatFileSchema, fingerprintCommand, type ServerDefinition } from "./definition.js";
import { assertName, assertTemporaryCall, validateGrantConfig } from "./guards.js";
import { writePrivateJson } from "./process.js";
import { summarize, TemporaryToolServer, waitForDrain } from "./server.js";

export interface TemporaryToolsRegistryOptions {
  readonly idleStopMs?: number;
  readonly idleCheckMs?: number;
}

/** Owns every chat's temporary tool servers for the lifetime of the core process. */
export class TemporaryToolsRegistry implements TemporaryToolsHost {
  private readonly servers = new Map<string, Map<string, TemporaryToolServer>>();
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly grants = new Map<string, TemporaryToolChildGrant>();
  private closed = false;
  private readonly removedChats = new Set<string>();
  /** child session → server key → token */
  private readonly childTokens = new Map<string, Map<string, { server: TemporaryToolServer; token: string }>>();
  private readonly onExit = () => this.killAllNow();
  private readonly idleStopMs: number;
  private readonly idleTimer: ReturnType<typeof setInterval>;

  constructor(
    private readonly directory: string,
    options: TemporaryToolsRegistryOptions = {},
  ) {
    process.once("exit", this.onExit);
    this.idleStopMs = options.idleStopMs ?? DEFAULT_IDLE_STOP_MS;
    this.idleTimer = setInterval(() => void this.stopIdle(), options.idleCheckMs ?? DEFAULT_IDLE_CHECK_MS);
    this.idleTimer.unref();
  }

  /** Make this registry reachable from separately bundled extensions (the subagent companion). */
  publish(): void {
    publishTemporaryToolsHost(this);
  }

  list(chatId: string, names?: readonly string[]): TemporaryToolServerSummary[] {
    const persisted = this.readChat(chatId);
    const running = this.servers.get(chatId) ?? new Map<string, TemporaryToolServer>();
    const all = new Set([...Object.keys(persisted), ...running.keys()]);
    return [...all]
      .filter((name) => !names || names.includes(name))
      .sort()
      .map((name) => {
        const server = running.get(name);
        const definition = server?.definition ?? persisted[name]!;
        return summarize(name, definition, server, this.serverDirectory(chatId, name));
      });
  }

  async start(
    chatId: string,
    request: TemporaryToolStartRequest,
    approve: TemporaryToolApprover,
    signal?: AbortSignal,
    beforeStart?: () => void,
  ): Promise<TemporaryToolServerSummary> {
    const check = () => { this.assertChatOpen(chatId); signal?.throwIfAborted(); beforeStart?.(); signal?.throwIfAborted(); };
    assertName(request.name);
    if (request.command.length === 0) throw new Error("command must contain at least one element");
    return this.exclusive(chatId, request.name, async () => {
      check();
      const { hash, pinnedFiles } = fingerprintCommand(request.command, request.cwd);
      const candidate = { command: [...request.command], cwd: request.cwd, hash, pinnedFiles };
      const current = this.servers.get(chatId)?.get(request.name);
      const persisted = this.readChat(chatId)[request.name];
      const identical = (definition: ServerDefinition | undefined) =>
        definition !== undefined &&
        definition.hash === hash &&
        definition.cwd === request.cwd &&
        JSON.stringify(definition.command) === JSON.stringify(request.command);

      if (current && current.status === "running" && identical(current.definition)) {
        return this.summary(chatId, request.name);
      }
      if (current && current.status === "running") {
        if (!request.onChange) {
          throw new Error(
            `Temporary tool "${request.name}" is already running a different definition (hash ${current.definition.hash}, ` +
              `${current.subagentSessions} subagent sessions). Pass on_change: "drain" to wait for those sessions to end, ` +
              `or "replace" to stop it now.`,
          );
        }
        if (request.onChange === "drain") await waitForDrain(current, signal);
      }

      if (!persisted) {
        const approved = await approve({
          name: request.name,
          command: request.command,
          cwd: request.cwd,
          hash,
          pinnedFiles,
        });
        if (!approved) throw new Error(`The user declined to start temporary tool "${request.name}"`);
      }
      check();
      if (current) await this.stopServer(chatId, current);
      check();
      const definition = { ...candidate, approvedAt: persisted?.approvedAt ?? new Date().toISOString() };
      this.writeDefinition(chatId, request.name, definition);
      await this.launch(chatId, request.name, definition, check, signal);
      return this.summary(chatId, request.name);
    });
  }

  async stop(chatId: string, name: string, beforeStop?: () => void): Promise<TemporaryToolServerSummary | undefined> {
    return this.exclusive(chatId, name, async () => {
      this.assertChatOpen(chatId); beforeStop?.();
      const server = this.servers.get(chatId)?.get(name);
      if (!server && !this.readChat(chatId)[name]) throw new Error(`No temporary tool named "${name}"`);
      const before = server ? this.summary(chatId, name) : this.list(chatId, [name])[0];
      if (server) await this.stopServer(chatId, server);
      this.assertChatOpen(chatId); beforeStop?.();
      this.writeDefinition(chatId, name, undefined);
      return before;
    });
  }

  async restart(
    chatId: string,
    name: string,
    beforeStart?: () => void,
  ): Promise<TemporaryToolServerSummary> {
    const check = () => { this.assertChatOpen(chatId); beforeStart?.(); };
    return this.exclusive(chatId, name, async () => {
      check();
      const definition = this.servers.get(chatId)?.get(name)?.definition ?? this.readChat(chatId)[name];
      if (!definition) throw new Error(`No temporary tool named "${name}"`);
      const current = this.servers.get(chatId)?.get(name);
      const { hash, pinnedFiles } = fingerprintCommand(definition.command, definition.cwd);
      let next = definition;
      if (hash !== definition.hash) {
        next = { ...definition, hash, pinnedFiles };
        this.writeDefinition(chatId, name, next);
      }
      if (current) await this.stopServer(chatId, current);
      check();
      await this.launch(chatId, name, next, check);
      return this.summary(chatId, name);
    });
  }

  /**
   * Start a registered server that is not running (after a crash or core restart) without asking
   * again, provided its pinned files still match the explicitly started version.
   */
  async ensureRunning(chatId: string, name: string, beforeStart?: () => void, options: TemporaryToolCallOptions = {}): Promise<TemporaryToolServerSummary> {
    const pinned = { ...options };
    const check = (definition?: ServerDefinition) => { this.assertChatOpen(chatId); assertTemporaryCall(pinned, definition); };
    check();
    // Do not return an old running instance ahead of an already queued replacement.
    return this.exclusive(chatId, name, async () => {
      check();
      const current = this.servers.get(chatId)?.get(name);
      if (current?.status === "running") { check(current.definition); return this.summary(chatId, name); }
      const definition = current?.definition ?? this.readChat(chatId)[name];
      if (!definition) {
        throw new Error(
          `No temporary tool named "${name}" in this chat. Start it first with temporary_tools({ op: "start", ... }).`,
        );
      }
      const { hash } = fingerprintCommand(definition.command, definition.cwd);
      if (hash !== definition.hash) {
        throw new Error(
          `Temporary tool "${name}" changed since it was started (hash ${definition.hash} → ${hash}). ` +
            `Start or restart it explicitly to use the new version.`,
        );
      }
      check(definition);
      if (current) this.servers.get(chatId)?.delete(name);
      await this.launch(chatId, name, definition, () => {
        check(definition); beforeStart?.(); pinned.beforeStart?.(); check(definition);
      }, pinned.signal);
      check(definition);
      return this.summary(chatId, name);
    });
  }

  async validateChildConfig(chatId: string, grant: TemporaryToolGrantSpec, beforeStart?: () => void, options: TemporaryToolCallOptions = {}): Promise<void> {
    assertName(grant.name);
    const config = validateGrantConfig(grant.config ?? {}), pinned = { ...options };
    await this.ensureRunning(chatId, grant.name, beforeStart, pinned);
    const server = this.servers.get(chatId)?.get(grant.name);
    if (!server) throw new Error(`Temporary tool "${grant.name}" is not running`);
    const guarded = this.dispatchOptions(chatId, grant.name, server, pinned);
    await server.validateChildConfig(config, guarded);
  }

  async callAsParent(
    chatId: string,
    name: string,
    tool: string,
    args: Record<string, unknown>,
    options?: TemporaryToolCallOptions,
  ): Promise<TemporaryToolCallOutcome> {
    const pinned = { ...options };
    await this.ensureRunning(chatId, name, undefined, pinned);
    const server = this.servers.get(chatId)?.get(name);
    if (!server) throw new Error(`Temporary tool "${name}" is not running`);
    return server.call(server.parentToken, tool, args, this.dispatchOptions(chatId, name, server, pinned));
  }

  recordChildGrant(parentSessionId: string, grant: TemporaryToolChildGrant): () => void {
    this.assertChatOpen(grant.chatId);
    const key = grantKey(parentSessionId, grant.agentId);
    if (this.grants.has(key)) {
      throw new Error(`Temporary-tool grant already exists for agent "${grant.agentId}"`);
    }
    const tools = Object.freeze(
      grant.tools.map((entry) =>
        Object.freeze({
          name: entry.name,
          config: validateGrantConfig(entry.config ?? {}),
        }),
      ),
    );
    const reservation = Object.freeze({ ...grant, tools });
    this.grants.set(key, reservation);
    // Reservation ownership is independent of per-run child session tokens.
    return () => {
      if (this.grants.get(key) === reservation) this.grants.delete(key);
    };
  }

  childGrant(parentSessionId: string, agentId: string): TemporaryToolChildGrant | undefined {
    return this.grants.get(grantKey(parentSessionId, agentId));
  }

  async callAsChild(
    childSessionId: string,
    grant: TemporaryToolChildGrant,
    name: string,
    tool: string,
    args: Record<string, unknown>,
    options?: TemporaryToolCallOptions,
  ): Promise<TemporaryToolCallOutcome> {
    this.assertChatOpen(grant.chatId);
    const granted = grant.tools.find((entry) => entry.name === name);
    if (!granted) throw new Error(`Temporary tool "${name}" was not granted to this agent`);
    const pinned = { ...options };
    await this.ensureRunning(grant.chatId, name, undefined, pinned);
    this.assertChatOpen(grant.chatId);
    const server = this.servers.get(grant.chatId)?.get(name);
    if (!server) throw new Error(`Temporary tool "${name}" is not running`);
    const guarded = this.dispatchOptions(grant.chatId, name, server, pinned);
    assertTemporaryCall(guarded, server.definition);
    const tokens = this.childTokens.get(childSessionId) ?? new Map();
    this.childTokens.set(childSessionId, tokens);
    const key = `${grant.chatId}\0${name}`;
    let entry = tokens.get(key);
    if (!entry || entry.server !== server) {
      entry = {
        server,
        token: server.grant({
          callerId: grant.agentId,
          agentType: grant.agentType,
          workspace: grant.workspace,
          parentChatId: grant.chatId,
        }),
      };
      tokens.set(key, entry);
    }
    return server.call(entry.token, tool, args, guarded, granted.config ?? {});
  }

  /** Close a finished or killed subagent's sessions so servers stop its in-flight work. */
  async releaseChild(childSessionId: string): Promise<void> {
    const tokens = this.childTokens.get(childSessionId);
    this.childTokens.delete(childSessionId);
    if (!tokens) return;
    await Promise.allSettled([...tokens.values()].map(({ server, token }) => server.revoke(token)));
  }

  /** Stop every running server owned by an archived chat, keeping registrations if restored later. */
  async stopChat(chatId: string): Promise<void> {
    await this.revokeChildren(chatId);
    const running = this.servers.get(chatId);
    if (running) await Promise.allSettled([...running.values()].map((server) => server.stop()));
    this.servers.delete(chatId);
  }

  /** Stop and forget every server owned by a deleted chat. */
  async removeChat(chatId: string): Promise<void> {
    this.removedChats.add(chatId);
    for (const [key, grant] of this.grants) {
      if (grant.chatId === chatId) this.grants.delete(key);
    }
    await this.revokeChildren(chatId);
    const running = this.servers.get(chatId);
    if (running) await Promise.allSettled([...running.values()].map((server) => server.stop()));
    this.servers.delete(chatId);
    rmSync(join(this.directory, chatId), { recursive: true, force: true });
  }

  /** Stop every running server; registrations persist so they restart lazily next time. */
  async close(): Promise<void> {
    this.closed = true;
    this.grants.clear();
    clearInterval(this.idleTimer);
    process.off("exit", this.onExit);
    await this.revokeChildren();
    const all = [...this.servers.values()].flatMap((chat) => [...chat.values()]);
    await Promise.allSettled(all.map((server) => server.stop()));
    this.servers.clear();
  }

  /**
   * Stop servers that have had no calls for the idle window. Registrations stay, so the next call
   * or subagent grant restarts the same explicitly started version without asking again.
   */
  private async stopIdle(): Promise<void> {
    const now = Date.now();
    for (const [chatId, chat] of this.servers) {
      for (const [name, server] of chat) {
        if (server.status !== "running" || server.inFlight > 0) continue;
        if (now - server.lastActivity < this.idleStopMs) continue;
        await this.exclusive(chatId, name, async () => {
          const current = this.servers.get(chatId)?.get(name);
          if (current !== server || server.inFlight > 0 || Date.now() - server.lastActivity < this.idleStopMs) return;
          await this.stopServer(chatId, server);
        }).catch(() => undefined);
      }
    }
  }

  private assertChatOpen(chatId: string): void {
    if (this.closed || this.removedChats.has(chatId)) {
      throw new Error("Temporary-tool owner is closed");
    }
  }

  private async revokeChildren(chatId?: string): Promise<void> {
    const revocations: Promise<void>[] = [];
    for (const [child, tokens] of this.childTokens) {
      for (const [key, entry] of tokens) {
        if (chatId !== undefined && entry.server.chatId !== chatId) continue;
        tokens.delete(key);
        revocations.push(entry.server.revoke(entry.token));
      }
      if (tokens.size === 0) this.childTokens.delete(child);
    }
    await Promise.allSettled(revocations);
  }

  private killAllNow(): void {
    for (const chat of this.servers.values()) for (const server of chat.values()) server.killNow();
  }

  private dispatchOptions(chatId: string, name: string, server: TemporaryToolServer, options: TemporaryToolCallOptions): TemporaryToolCallOptions {
    return { ...options, assertCurrent: () => {
      this.assertChatOpen(chatId); options.signal?.throwIfAborted(); options.assertCurrent?.();
      if (this.servers.get(chatId)?.get(name) !== server || server.status !== "running") {
        throw new Error("Temporary tool server incarnation changed before dispatch");
      }
    } };
  }

  private async launch(chatId: string, name: string, definition: ServerDefinition, beforeStart?: () => void, signal?: AbortSignal): Promise<void> {
    this.assertChatOpen(chatId);
    const server = new TemporaryToolServer(chatId, name, definition, this.serverDirectory(chatId, name));
    const chat = this.servers.get(chatId) ?? new Map<string, TemporaryToolServer>();
    this.servers.set(chatId, chat);
    chat.set(name, server);
    try {
      await server.start(() => { this.assertChatOpen(chatId); beforeStart?.(); }, signal);
      this.assertChatOpen(chatId);
    } catch (error) {
      await server.stop();
      chat.delete(name);
      throw error;
    }
  }

  private async stopServer(chatId: string, server: TemporaryToolServer): Promise<void> {
    for (const [child, tokens] of this.childTokens) {
      for (const [key, entry] of tokens) if (entry.server === server) tokens.delete(key);
      if (tokens.size === 0) this.childTokens.delete(child);
    }
    await server.stop();
    this.servers.get(chatId)?.delete(server.name);
  }

  private summary(chatId: string, name: string): TemporaryToolServerSummary {
    const summary = this.list(chatId, [name])[0];
    if (!summary) throw new Error(`No temporary tool named "${name}"`);
    return summary;
  }

  private exclusive<T>(chatId: string, name: string, work: () => Promise<T>): Promise<T> {
    const key = `${chatId}\0${name}`;
    const previous = this.locks.get(key) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(work);
    this.locks.set(key, next);
    void next.finally(() => {
      if (this.locks.get(key) === next) this.locks.delete(key);
    }).catch(() => undefined);
    return next;
  }

  private serverDirectory(chatId: string, name: string): string {
    return join(this.directory, chatId, name);
  }

  private chatFile(chatId: string): string {
    return join(this.directory, chatId, "servers.json");
  }

  private readChat(chatId: string): Record<string, ServerDefinition> {
    const file = this.chatFile(chatId);
    if (!existsSync(file)) return {};
    const parsed = chatFileSchema.safeParse(JSON.parse(readFileSync(file, "utf8")));
    return parsed.success ? parsed.data.servers : {};
  }

  private writeDefinition(chatId: string, name: string, definition: ServerDefinition | undefined): void {
    const servers = { ...this.readChat(chatId) };
    if (definition) servers[name] = definition;
    else delete servers[name];
    writePrivateJson(this.chatFile(chatId), { servers });
  }
}

function grantKey(parentSessionId: string, agentId: string): string {
  return `${parentSessionId}\0${agentId}`;
}
