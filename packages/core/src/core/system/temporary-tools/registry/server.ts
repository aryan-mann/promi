import { spawn, type ChildProcess } from "node:child_process";
import {
  closeSync,
  fstatSync,
  mkdirSync,
  openSync,
  readSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

import {
  TEMPORARY_TOOL_CONFIG_META_KEY,
  TEMPORARY_TOOL_CONFIG_RESOURCE_URI,
  type TemporaryToolCallOptions,
  type TemporaryToolCallOutcome,
  type TemporaryToolCaller,
  type TemporaryToolInfo,
  type TemporaryToolProgress,
  type TemporaryToolServerSummary,
} from "../host.js";
import {
  CALL_IDLE_TIMEOUT_MS,
  CALL_MAX_TOTAL_MS,
  LOG_TAIL_BYTES,
  READY_TIMEOUT_MS,
  STOP_GRACE_MS,
} from "./constants.js";
import { fingerprintCommand, type ServerDefinition } from "./definition.js";
import { assertTemporaryCall } from "./guards.js";
import { connectClient, exposesConfigResource } from "./mcp-client.js";
import { freePort, mintToken, signalGroup, writePrivateJson } from "./process.js";

export interface CallerRecord extends TemporaryToolCaller {
  readonly parentChatId: string;
}

/** One running (or restartable) local MCP server owned by a chat. */
export class TemporaryToolServer {
  status: TemporaryToolServerSummary["status"] = "stopped";
  tools: TemporaryToolInfo[] = [];
  startedAt: Date | undefined;
  exitDetail: string | undefined;
  /** Calls currently executing; a server with in-flight calls is never idle. */
  inFlight = 0;
  /** Whether this server exposes the fixed per-child configuration validation resource. */
  acceptsChildConfig = false;
  lastActivity = Date.now();
  private child: ChildProcess | undefined;
  private exited: Promise<void> | undefined;
  private port: number | undefined;
  private readonly callers = new Map<string, CallerRecord>();
  private readonly clients = new Map<string, Promise<Client>>();
  private readonly revoking = new Set<string>();
  readonly parentToken = mintToken();

  constructor(
    readonly chatId: string,
    readonly name: string,
    readonly definition: ServerDefinition,
    readonly directory: string,
  ) {
    this.callers.set(this.parentToken, {
      callerId: "parent",
      agentType: "chat",
      workspace: definition.cwd,
      parentChatId: chatId,
    });
  }

  get logFile(): string {
    return join(this.directory, "server.log");
  }

  get subagentSessions(): number {
    return this.callers.size - 1 - this.revoking.size;
  }

  async start(beforeStart?: () => void, signal?: AbortSignal): Promise<void> {
    const check = () => { signal?.throwIfAborted(); beforeStart?.(); signal?.throwIfAborted(); };
    check();
    const stateDir = join(this.directory, "state");
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    this.writeCallers();
    this.port = await freePort();
    this.status = "starting";
    this.exitDetail = undefined;
    const log = openSync(this.logFile, "a", 0o600);
    const [executable, ...args] = this.definition.command;
    let child: ChildProcess;
    try {
      writeFileSync(log, `\n--- ${new Date().toISOString()} starting ${this.definition.command.join(" ")}\n`);
      // freePort was asynchronous. Recheck the ORIGINAL caller and pinned bytes at
      // the physical boundary, with no await between this check and spawn.
      check();
      if (fingerprintCommand(this.definition.command, this.definition.cwd).hash !== this.definition.hash) {
        throw new Error("Temporary tool version changed before launch");
      }
      child = spawn(executable!, args, {
        cwd: this.definition.cwd,
        env: {
          ...process.env,
          PROMI_MCP_PORT: String(this.port),
          PROMI_CALLERS_FILE: this.callersFile,
          PROMI_TOOL_STATE_DIR: stateDir,
        },
        detached: true,
        stdio: ["ignore", log, log],
      });
    } finally {
      closeSync(log);
    }
    this.child = child;
    this.exited = new Promise((resolveExit) => {
      child.once("error", (error) => {
        this.exitDetail = error.message;
        this.markExited();
        resolveExit();
      });
      child.once("exit", (code, signal) => {
        this.exitDetail = signal ? `signal ${signal}` : `exit code ${code ?? "unknown"}`;
        this.markExited();
        resolveExit();
      });
    });
    try {
      await this.waitUntilReady(check, signal);
      check();
    } catch (error) {
      await this.stop();
      throw error;
    }
    this.startedAt = new Date();
    this.lastActivity = Date.now();
    this.status = "running";
  }

  async stop(): Promise<void> {
    if (this.status === "stopped" || this.status === "exited") {
      this.status = "stopped";
      return;
    }
    this.status = "stopping";
    await Promise.allSettled([...this.clients.keys()].map((token) => this.closeClient(token)));
    const child = this.child;
    if (child?.pid !== undefined && child.exitCode === null && child.signalCode === null) {
      signalGroup(child.pid, "SIGTERM");
      const exited = await Promise.race([
        this.exited?.then(() => true),
        sleep(STOP_GRACE_MS).then(() => false),
      ]);
      if (!exited) signalGroup(child.pid, "SIGKILL");
      await this.exited;
    }
    this.child = undefined;
    this.status = "stopped";
  }

  /** Synchronous last resort used when the host process is exiting. */
  killNow(): void {
    if (this.child?.pid !== undefined) signalGroup(this.child.pid, "SIGKILL");
  }

  grant(caller: CallerRecord): string {
    const token = mintToken();
    this.callers.set(token, caller);
    this.writeCallers();
    return token;
  }

  async revoke(token: string): Promise<void> {
    if (token === this.parentToken || this.revoking.has(token)) return;
    // Counted as gone immediately; the token stays valid just long enough to close its session,
    // which is how the server learns to stop any work still running for this caller.
    this.revoking.add(token);
    try {
      await this.closeClient(token);
    } finally {
      this.callers.delete(token);
      this.revoking.delete(token);
      this.writeCallers();
    }
  }

  async validateChildConfig(config: Readonly<Record<string, unknown>>, options: TemporaryToolCallOptions = {}): Promise<void> {
    assertTemporaryCall(options, this.definition);
    if (!this.acceptsChildConfig) {
      if (Object.keys(config).length > 0) {
        throw new Error(
          `Temporary tool "${this.name}" does not expose ${TEMPORARY_TOOL_CONFIG_RESOURCE_URI}; its per-agent config must be empty`,
        );
      }
      return;
    }
    try {
      const client = await this.client(this.parentToken, options.signal);
      assertTemporaryCall(options, this.definition);
      if (this.status !== "running") throw new Error("Temporary tool stopped before config validation");
      await client.readResource({
        uri: TEMPORARY_TOOL_CONFIG_RESOURCE_URI,
        _meta: { [TEMPORARY_TOOL_CONFIG_META_KEY]: config },
      }, options.signal ? { signal: options.signal } : undefined);
      assertTemporaryCall(options, this.definition);
    } catch (error) {
      throw new Error(
        `Temporary tool "${this.name}" rejected its per-agent config: ${errorText(error)}`,
        { cause: error },
      );
    }
  }

  async call(
    token: string,
    tool: string,
    args: Record<string, unknown>,
    options: TemporaryToolCallOptions = {},
    grantConfig: Readonly<Record<string, unknown>> = {},
  ): Promise<TemporaryToolCallOutcome> {
    assertTemporaryCall(options, this.definition);
    if (this.status !== "running") throw new Error(`Temporary tool "${this.name}" is not running`);
    this.inFlight++;
    this.lastActivity = Date.now();
    try {
      const client = await this.client(token, options.signal);
      // Initializing a new child session can await while a replacement/revocation
      // queues. Pin the actual server object as well as its code hash at dispatch.
      assertTemporaryCall(options, this.definition);
      if (this.status !== "running" || !this.callers.has(token) || this.revoking.has(token)) {
        throw new Error("Temporary tool caller/server retired before dispatch");
      }
      const result = await client.callTool(
        {
          name: tool,
          arguments: args,
          _meta: { [TEMPORARY_TOOL_CONFIG_META_KEY]: grantConfig },
        },
        undefined,
        {
        ...(options.signal ? { signal: options.signal } : {}),
        timeout: CALL_IDLE_TIMEOUT_MS,
        maxTotalTimeout: CALL_MAX_TOTAL_MS,
        resetTimeoutOnProgress: true,
        ...(options.onProgress
          ? {
              onprogress: (progress: TemporaryToolProgress) => options.onProgress?.(progress),
            }
          : {}),
        },
      );
      assertTemporaryCall(options, this.definition);
      const content = Array.isArray(result.content)
        ? (result.content as Array<Record<string, unknown>>)
        : [{ type: "text", text: JSON.stringify(result.toolResult ?? null) }];
      return {
        content,
        ...(result.structuredContent !== undefined
          ? { structuredContent: result.structuredContent }
          : {}),
        isError: result.isError === true,
      };
    } catch (error) {
      // A broken connection is never retried automatically: the call may already have side effects.
      if (this.status !== "running") this.clients.delete(token);
      throw error;
    } finally {
      this.inFlight--;
      this.lastActivity = Date.now();
    }
  }

  private get callersFile(): string {
    return join(this.directory, "callers.json");
  }

  private get url(): URL {
    if (this.port === undefined) throw new Error("Temporary tool server has no port");
    return new URL(`http://127.0.0.1:${this.port}/mcp`);
  }

  private writeCallers(): void {
    const document = Object.fromEntries(
      [...this.callers].map(([token, caller]) => [
        token,
        {
          caller_id: caller.callerId,
          agent_type: caller.agentType,
          workspace: caller.workspace,
          parent_chat_id: caller.parentChatId,
        },
      ]),
    );
    writePrivateJson(this.callersFile, document);
  }

  private client(token: string, signal?: AbortSignal): Promise<Client> {
    signal?.throwIfAborted();
    let client = this.clients.get(token);
    if (!client) {
      client = connectClient(this.url, token, signal);
      this.clients.set(token, client);
      client.catch(() => this.clients.delete(token));
    }
    return client;
  }

  private async closeClient(token: string): Promise<void> {
    const pending = this.clients.get(token);
    this.clients.delete(token);
    if (!pending) return;
    try {
      const client = await pending;
      const transport = client.transport;
      if (transport instanceof StreamableHTTPClientTransport) {
        await Promise.race([transport.terminateSession().catch(() => undefined), sleep(5_000)]);
      }
      await client.close();
    } catch {
      // The connection already failed or the server is gone.
    }
  }

  private async waitUntilReady(check: () => void, signal?: AbortSignal): Promise<void> {
    const deadline = Date.now() + READY_TIMEOUT_MS;
    let lastError: unknown;
    while (Date.now() < deadline) {
      check();
      if (this.status === "exited") {
        throw new Error(
          `Temporary tool "${this.name}" exited during startup (${this.exitDetail ?? "unknown"}).\n${this.logTail()}`,
        );
      }
      let connected: Client | undefined;
      try {
        const client = await connectClient(this.url, this.parentToken, signal);
        connected = client;
        this.clients.set(this.parentToken, Promise.resolve(client));
        check();
        const listed = await client.listTools(undefined, signal ? { signal } : undefined);
        check();
        this.tools = listed.tools.map((tool) => ({
          name: tool.name,
          ...(tool.description ? { description: tool.description } : {}),
          inputSchema: tool.inputSchema as Record<string, unknown>,
        }));
        this.acceptsChildConfig = await exposesConfigResource(client, signal);
        check();
        return;
      } catch (error) {
        lastError = error;
        this.clients.delete(this.parentToken);
        await connected?.close().catch(() => undefined);
        check();
        await sleep(250, undefined, signal ? { signal } : undefined);
      }
    }
    throw new Error(
      `Temporary tool "${this.name}" did not answer MCP initialize and tools/list within ${READY_TIMEOUT_MS / 1000}s` +
        ` on 127.0.0.1:${this.port}/mcp (${errorText(lastError)}).\n${this.logTail()}`,
    );
  }

  private markExited(): void {
    if (this.status !== "stopping") this.status = "exited";
    this.clients.clear();
  }

  logTail(): string {
    try {
      const descriptor = openSync(this.logFile, "r");
      try {
        const size = fstatSync(descriptor).size;
        const length = Math.min(size, LOG_TAIL_BYTES);
        const buffer = Buffer.alloc(length);
        readSync(descriptor, buffer, 0, length, size - length);
        return `Log tail (${this.logFile}):\n${buffer.toString("utf8")}`;
      } finally {
        closeSync(descriptor);
      }
    } catch {
      return `No server log at ${this.logFile}`;
    }
  }
}

export function summarize(
  name: string,
  definition: ServerDefinition,
  server: TemporaryToolServer | undefined,
  directory: string,
): TemporaryToolServerSummary {
  let changedSinceStart = false;
  try {
    changedSinceStart = fingerprintCommand(definition.command, definition.cwd).hash !== definition.hash;
  } catch {
    changedSinceStart = true;
  }
  return {
    name,
    status: server?.status ?? "stopped",
    command: definition.command,
    cwd: definition.cwd,
    hash: definition.hash,
    pinnedFiles: definition.pinnedFiles,
    changedSinceStart,
    subagentSessions: server?.subagentSessions ?? 0,
    ...(server?.startedAt ? { startedAt: server.startedAt.toISOString() } : {}),
    ...(server?.exitDetail ? { exitDetail: server.exitDetail } : {}),
    logFile: join(directory, "server.log"),
    tools: server?.tools ?? [],
  };
}

export async function waitForDrain(server: TemporaryToolServer, signal: AbortSignal | undefined): Promise<void> {
  while (server.subagentSessions > 0) {
    if (signal?.aborted) throw signal.reason ?? new Error("Cancelled while draining");
    await sleep(1_000, undefined, signal ? { signal } : undefined);
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
