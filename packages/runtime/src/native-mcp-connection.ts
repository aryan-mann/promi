import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import type { Extension } from "@earendil-works/pi-durable";
import { createNativeMcpSource, type NativeMcpSourceOptions } from "./native-mcp.js";

export type NativeConnectionStatus = "not-connected" | "connecting" | "connected" | "stale" | "needs-auth" | "failed" | "disabled";
export interface NativeConnectionState { readonly id: string; readonly status: NativeConnectionStatus; readonly epoch: number; readonly tools: number }
export interface NativeConnectionPin {
  readonly signal: AbortSignal;
  assertCurrent(): void;
  dispose(): void;
}
export interface NativeMcpConnectionOptions {
  readonly id: string;
  /** Pin the actual approved config/source incarnation synchronously BEFORE transport creation. */
  readonly pin: () => NativeConnectionPin;
  /** Unconnected transport; credentials/auth provider stay in host closures. Never retry tools/call. */
  readonly transport: (pin: NativeConnectionPin) => Promise<Transport>;
  /** Real host TaskRuntime scope covering transport creation, initialize and discovery.
   * It MUST end before registry publication (which drains the global Harness). */
  readonly connectScope?: <T>(work: () => Promise<T>) => Promise<T>;
  readonly enabled: () => boolean;
  /** Native permission/source wrappers must be applied by the owner before registry installation. */
  readonly publish: (extension: Extension | undefined) => Promise<void>;
  readonly source?: Pick<NativeMcpSourceOptions, "invoke" | "resources">;
  readonly changed?: (state: NativeConnectionState) => void;
  /** Classify only; never expose raw errors (URLs, headers and SDK errors can contain secrets). */
  readonly needsAuth?: (error: unknown) => boolean;
}

function abortable<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => { cleanup(); reject(new Error("MCP connection revoked")); };
    const cleanup = () => signal.removeEventListener("abort", abort);
    signal.addEventListener("abort", abort, { once: true });
    void pending.then(value => { cleanup(); resolve(value); }, error => { cleanup(); reject(error); });
    if (signal.aborted) abort();
  });
}
/** One active owner per configured server. Explicit reload only; no automatic reconnect/replay. */
export class NativeMcpConnection {
  #epoch = 0;
  #state: NativeConnectionState;
  #active?: { controller: AbortController; pin: NativeConnectionPin; client: Client; source: ReturnType<typeof createNativeMcpSource> };
  #opening?: { controller: AbortController; pin: NativeConnectionPin };
  #serial: Promise<void> = Promise.resolve();
  #closed = false;
  constructor(private readonly options: NativeMcpConnectionOptions) {
    this.#state = { id: options.id, epoch: 0, status: "not-connected", tools: 0 };
  }
  snapshot(): NativeConnectionState { return { ...this.#state }; }
  #status(status: NativeConnectionStatus, tools = 0): void {
    this.#state = { id: this.options.id, epoch: this.#epoch, status, tools };
    this.options.changed?.(this.snapshot());
  }
  #retire(): void {
    const active = this.#active, opening = this.#opening;
    this.#active = undefined; this.#opening = undefined;
    ++this.#epoch;
    if (opening) { opening.controller.abort(); opening.pin.dispose(); }
    if (!active) return;
    active.source.dispose(); active.controller.abort(); active.pin.dispose();
    // Do not wait for a remote close before revoking local call authority.
    void active.client.close().catch(() => {});
  }
  /** Synchronous revocation is deliberately separate from the serialized idle registry publication. */
  disable(): Promise<void> {
    this.#retire(); this.#status("disabled");
    return this.#enqueue(() => this.options.publish(undefined));
  }
  reload(): Promise<void> {
    this.#retire();
    const epoch = this.#epoch;
    return this.#enqueue(async () => {
      await this.options.publish(undefined);
      if (this.#closed || epoch !== this.#epoch || !this.options.enabled()) return;
      let pin: NativeConnectionPin | undefined;
      let transport: Transport | undefined;
      let client: Client | undefined;
      const controller = new AbortController();
      try {
        pin = this.options.pin();
        this.#opening = { controller, pin };
        const originalPin = pin;
        const signal = AbortSignal.any([controller.signal, pin.signal]);
        const check = () => {
          signal.throwIfAborted(); originalPin.assertCurrent();
          if (this.#closed || epoch !== this.#epoch || !this.options.enabled()) throw new Error("MCP connection revoked");
        };
        check(); this.#status("connecting");
        const extension = await (this.options.connectScope ?? (async work => work()))(async () => {
        // Late transports are closed even if their factory ignores cancellation.
        const pending = this.options.transport({ signal, assertCurrent: check, dispose: () => controller.abort() });
        void pending.then(late => { if (signal.aborted) void late.close().catch(() => {}); }, () => {});
        transport = await abortable(pending, signal);
        check();
        client = new Client({ name: "promi-native", version: "1" }, { capabilities: {} });
        const ownedClient = client;
        const source = createNativeMcpSource({ id: this.options.id, client,
          enabled: () => { try { check(); return true; } catch { return false; } }, ...this.options.source });
        this.#opening = undefined;
        this.#active = { controller, pin: originalPin, client, source };
        const revoke = () => {
          if (this.#active?.client !== ownedClient) return;
          this.#retire(); this.#status("stale");
          // Revoked registrations cannot call even before the owner reaches its idle rebind.
          void this.#enqueue(() => this.options.publish(undefined)).catch(() => {});
        };
        signal.addEventListener("abort", revoke, { once: true });
        client.onerror = error => {
          // Classifier sees private SDK errors; product state only gets a finite category.
          if (this.#active?.client === ownedClient && this.options.needsAuth?.(error)) { revoke(); this.#status("needs-auth"); }
        };
        client.onclose = revoke;
        client.setNotificationHandler(ToolListChangedNotificationSchema, revoke);
        await client.connect(transport, { signal, timeout: 30_000 });
        check();
        const discovered = await source.refresh();
        check(); return discovered;
        });
        check();
        await this.options.publish(extension);
        check(); this.#status("connected", extension.tools?.length ?? 0);
      } catch (error) {
        const wasCurrent = epoch === this.#epoch;
        if (this.#opening?.controller === controller) this.#opening = undefined;
        controller.abort();
        // Never retire a replacement created by a later owner.
        if (this.#active?.client === client) this.#retire();
        else { pin?.dispose(); void client?.close().catch(() => {}); }
        void transport?.close().catch(() => {});
        if (!this.#closed && wasCurrent && this.#state.status !== "disabled")
          this.#status(this.options.needsAuth?.(error) ? "needs-auth" : "failed");
        // Fixed message only; raw error remains private, not a cause on model-visible exceptions.
        throw new Error("MCP connection could not be loaded; review connection status and explicitly reload");
      }
    });
  }
  #enqueue(work: () => Promise<void>): Promise<void> {
    const pending = this.#serial.then(work);
    this.#serial = pending.catch(() => {}); return pending;
  }
  async close(): Promise<void> {
    this.#closed = true; this.#retire(); this.#status("disabled");
    await this.#enqueue(() => this.options.publish(undefined));
  }
}
