/**
 * Structural contract and cross-bundle lookup for the core's temporary tools registry.
 *
 * The core owns the registry; separately bundled extensions (the subagent companion) reach it
 * through `globalThis`. Keep this module dependency-free so importing it never pulls the MCP SDK
 * into another bundle.
 */

/** Tool-name and server-name rule shared by the tool schema and the registry. */
export const TEMPORARY_TOOL_NAME_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/;
/** Optional fixed MCP resource through which a server validates per-child configuration. */
export const TEMPORARY_TOOL_CONFIG_RESOURCE_URI = "promi://temporary-tool/config";
/** Namespaced MCP request metadata carrying immutable per-child configuration. */
export const TEMPORARY_TOOL_CONFIG_META_KEY = "com.promi/temporary-tool-config";

const REGISTRY_SYMBOL = Symbol.for("@promi/temporary-tools/registry/v1");

export interface TemporaryToolCaller {
  /** Parent-chosen subagent ID, or `parent` for the chat itself. */
  readonly callerId: string;
  readonly agentType: string;
  readonly workspace: string;
}

export interface TemporaryToolInfo {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema: Record<string, unknown>;
}

export interface TemporaryToolProgress {
  readonly progress: number;
  readonly total?: number;
  readonly message?: string;
}

export interface TemporaryToolCallOutcome {
  readonly content: ReadonlyArray<Record<string, unknown>>;
  readonly structuredContent?: unknown;
  readonly isError: boolean;
}

export interface TemporaryToolServerSummary {
  readonly name: string;
  readonly status: "starting" | "running" | "stopping" | "stopped" | "exited";
  readonly command: readonly string[];
  readonly cwd: string;
  readonly hash: string;
  readonly pinnedFiles: readonly string[];
  readonly changedSinceStart: boolean;
  readonly subagentSessions: number;
  readonly startedAt?: string;
  readonly exitDetail?: string;
  readonly logFile: string;
  readonly tools: readonly TemporaryToolInfo[];
}

export interface TemporaryToolStartRequest {
  readonly name: string;
  readonly command: readonly string[];
  readonly cwd: string;
  /** How to treat a running server with the same name but a different definition. */
  readonly onChange?: "drain" | "replace";
}

/** What the user is asked to approve before a server name is registered for the first time. */
export interface TemporaryToolApprovalRequest {
  readonly name: string;
  readonly command: readonly string[];
  readonly cwd: string;
  readonly hash: string;
  readonly pinnedFiles: readonly string[];
}

export type TemporaryToolApprover = (request: TemporaryToolApprovalRequest) => Promise<boolean>;

export interface TemporaryToolCallOptions {
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: TemporaryToolProgress) => void;
  /** Host-only frozen source hash; checked at actual launch and dispatch. */
  readonly expectedHash?: string;
  /** Original caller/source guard; rechecked after queues/session initialization. */
  readonly assertCurrent?: () => void;
  /** Original host sandbox/cancellation guard; called at physical spawn, never serialized. */
  readonly beforeStart?: () => void;
}

/** One shared server and its immutable per-child configuration. */
export interface TemporaryToolGrantSpec {
  readonly name: string;
  readonly config?: Readonly<Record<string, unknown>>;
}

/** A child grant recorded by the parent when a subagent is prepared. */
export interface TemporaryToolChildGrant {
  readonly chatId: string;
  readonly tools: readonly TemporaryToolGrantSpec[];
  readonly agentId: string;
  readonly agentType: string;
  readonly workspace: string;
}

/**
 * Registry surface shared across separately bundled extensions through `globalThis`.
 * Keep this interface structural: bundles must not rely on class identity.
 */
export interface TemporaryToolsHost {
  list(chatId: string, names?: readonly string[]): TemporaryToolServerSummary[];
  ensureRunning(chatId: string, name: string, beforeStart?: () => void, options?: TemporaryToolCallOptions): Promise<TemporaryToolServerSummary>;
  validateChildConfig(chatId: string, grant: TemporaryToolGrantSpec, beforeStart?: () => void, options?: TemporaryToolCallOptions): Promise<void>;
  recordChildGrant(parentSessionId: string, grant: TemporaryToolChildGrant): () => void;
  childGrant(parentSessionId: string, agentId: string): TemporaryToolChildGrant | undefined;
  callAsChild(
    childSessionId: string,
    grant: TemporaryToolChildGrant,
    name: string,
    tool: string,
    args: Record<string, unknown>,
    options?: TemporaryToolCallOptions,
  ): Promise<TemporaryToolCallOutcome>;
  releaseChild(childSessionId: string): Promise<void>;
}

/** Publish the core's registry for separately bundled extensions. */
export function publishTemporaryToolsHost(host: TemporaryToolsHost): void {
  (globalThis as Record<symbol, unknown>)[REGISTRY_SYMBOL] = host;
}

/** Look up the core's registry from a separately bundled extension. */
export function temporaryToolsHost(): TemporaryToolsHost | undefined {
  return (globalThis as Record<symbol, unknown>)[REGISTRY_SYMBOL] as TemporaryToolsHost | undefined;
}
