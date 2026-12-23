import { AsyncResource } from "node:async_hooks";
import { setImmediate } from "node:timers/promises";
import { Permissions, type PermissionReceipt, type PromiRuntime } from "@promi/runtime";
import { context, type ConversationId, type TaskId } from "@promi/runtime/native";
import type { InteractionBroker } from "../state/interaction-broker.js";

type Pending = { controller: AbortController; publicId: string };
const RETRY_DELAY_MS = [100, 400, 1_000] as const;
type Retry = { attempts: number; cancelOnly: boolean; timer?: ReturnType<typeof setTimeout> };
export interface DurableConsentOptions {
  runtime: PromiRuntime;
  interactions: InteractionBroker;
  /** Must resolve actual native task ownership, rejecting unattended/unknown callers.
   * Not an argument supplied by a model or an inherited AsyncLocalStorage flag. */
  authorizeInteraction(taskId: TaskId): Promise<boolean>;
  diagnostic(message: string): void;
}

/** Native receipts are authoritative. Existing renderer dialogs carry only a one-shot reply.
 * Construct at host bootstrap, outside tool execution, and close before closing the engine. */
export class DurableConsentBridge {
  private readonly pending = new Map<string, Pending>();
  private readonly retries = new Map<string, Retry>();
  private readFailures = 0;
  private readRetry: ReturnType<typeof setTimeout> | undefined;
  private readonly scope = new AsyncResource("PromiDurableConsent");
  private readonly observation;
  private readonly stopEligibility: () => void;
  private running: Promise<void> | undefined;
  private dirty = false;
  private closed = false;

  constructor(private readonly options: DurableConsentOptions) {
    this.stopEligibility = options.runtime.onPermissionEligibility(() => this.changed());
    this.observation = options.runtime.engine.observeCommits({
      // Observers run on the native publication line: record only, never await here.
      advance: () => this.changed(),
      end: () => this.close(),
    });
    this.changed();
  }

  /** Await the current observation/reconciliation turn; does not mint eligibility. */
  async flush() { while (this.running) await this.running; }

  /** Explicit host retry after a displayed failure never reuses a human answer. */
  refresh() {
    this.clearReadRetry();
    this.readFailures = 0;
    for (const key of this.retries.keys()) this.clearRetry(key);
    this.changed();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.observation?.detach(); this.stopEligibility();
    for (const entry of this.pending.values()) entry.controller.abort();
    this.pending.clear();
    for (const key of this.retries.keys()) this.clearRetry(key);
    this.clearReadRetry();
    this.scope.emitDestroy();
  }

  private report(message: string) {
    try { this.options.diagnostic(message); } catch { /* diagnostics cannot break native observation */ }
  }

  private changed() {
    if (this.closed) return;
    this.dirty = true;
    if (this.running || this.readRetry) return;
    // Use the host bootstrap context, not the ALS context of whichever tool committed last.
    // Yield between passes so native commit bursts cannot starve expiry, IPC,
    // or the retry timer while the observed state is changing.
    this.running = setImmediate().then(() => this.scope.runInAsyncScope(async () => {
      if (this.closed) return;
      this.dirty = false;
      await this.reconcile();
      this.readFailures = 0;
    })).catch(() => {
      if (this.closed) return;
      const failures = this.readFailures++;
      const delay = RETRY_DELAY_MS[failures];
      if (delay === undefined) {
        this.dirty = false;
        if (failures === RETRY_DELAY_MS.length) this.report("Native permission state could not be read. No new approval dialog was opened.");
        return;
      }
      this.readRetry = setTimeout(() => {
        this.readRetry = undefined;
        this.changed();
      }, delay);
      this.readRetry.unref();
    }).finally(() => {
      this.running = undefined;
      if (this.dirty && !this.closed) this.changed();
    });
  }

  private clearReadRetry() {
    if (this.readRetry) clearTimeout(this.readRetry);
    this.readRetry = undefined;
  }

  private clearRetry(key: string) {
    const retry = this.retries.get(key);
    if (retry?.timer) clearTimeout(retry.timer);
    this.retries.delete(key);
  }

  private retry(key: string, previous: Retry | undefined, decisionAttempted: boolean) {
    // A write might have committed before it failed. Re-read native state on
    // every retry; never replay a human answer after an ambiguous write.
    let cancelOnly = decisionAttempted || previous?.cancelOnly === true;
    let attempts = previous?.cancelOnly === cancelOnly ? previous.attempts + 1 : 0;
    if (!cancelOnly && attempts >= RETRY_DELAY_MS.length) {
      cancelOnly = true;
      attempts = 0;
    }
    const retry: Retry = { attempts, cancelOnly };
    const delay = RETRY_DELAY_MS[attempts];
    if (delay !== undefined) {
      retry.timer = setTimeout(() => { delete retry.timer; this.changed(); }, delay);
      retry.timer.unref();
    } else {
      this.report("The permission outcome could not be confirmed. The request will expire if it is still pending.");
    }
    this.retries.set(key, retry);
  }

  private async reconcile() {
    const { runtime } = this.options;
    const inspected = await runtime.engine.inspect(context.BACKGROUND_CONTEXT);
    const active = new Set<TaskId>(inspected.tasks.map(({ record }) => record.id));
    const owners = new Set(inspected.tasks.map(({ record }) => record.conversationId));
    const visible = new Set<string>();
    for (const owner of owners) {
      const identity = await runtime.publicIdentity(owner);
      if (!identity) continue;
      const document = await runtime.engine.snapshot(Permissions, owner, context.BACKGROUND_CONTEXT);
      for (const receipt of document?.items ?? []) {
        if (receipt.status !== "pending" || !active.has(receipt.taskId) || !runtime.permissionActionable(receipt)) continue;
        const key = `${owner}:${receipt.id}`;
        visible.add(key);
        const retry = this.retries.get(key);
        if (this.pending.has(key) || retry?.timer || (retry && retry.attempts >= RETRY_DELAY_MS.length) || this.closed) continue;
        const entry: Pending = { controller: new AbortController(), publicId: identity.publicId };
        this.pending.set(key, entry);
        void this.present(key, entry, owner, receipt, identity.child, retry);
      }
    }
    for (const [key, entry] of this.pending) {
      if (visible.has(key)) continue;
      entry.controller.abort(); this.pending.delete(key);
    }
    for (const key of this.retries.keys()) if (!visible.has(key)) this.clearRetry(key);
  }

  private async present(key: string, entry: Pending, owner: ConversationId, receipt: PermissionReceipt, child: boolean, retry?: Retry) {
    const { runtime, interactions } = this.options;
    const signal = entry.controller.signal;
    let decisionAttempted = false;
    try {
      if (retry?.cancelOnly) {
        decisionAttempted = true;
        await runtime.decideOwned(entry.publicId, owner, receipt.id, "cancelled");
        return;
      }
      const interactive = await this.options.authorizeInteraction(receipt.taskId);
      if (signal.aborted || this.closed) return;
      if (!interactive) {
        decisionAttempted = true;
        await runtime.decideOwned(entry.publicId, owner, receipt.id, "deny");
        this.report("An unattended or unverified task requested approval. The request was denied.");
        return;
      }
      // Only the permission owner's exact bounded RAW/EFFECTIVE-equal recovery
      // preview is shown. No credentials, callbacks, Models or preview I/O.
      if (!runtime.permissionActionable(receipt)) return;
      const response = await interactions.request({
        kind: "confirm", sessionId: entry.publicId,
        title: receipt.attempt?.preview ? "Revalidate the original action?" : child ? "Allow this delegated task?" : "Allow this tool call?",
        message: receipt.attempt?.preview
          ? `Original action: ${receipt.attempt.original}\nFresh confirmation of the EXACT current model-authored action:\n${receipt.attempt.preview}`
          : `${receipt.tool}\n${receipt.summary}`,
        confirmLabel: "Allow once",
      }, signal);
      if (signal.aborted || this.closed || !runtime.permissionActionable(receipt)) return;
      const decision = response.status === "cancelled" ? "cancelled" : response.confirmed ? "allow" : "deny";
      // The native decision is durable before the waiting tool can proceed; its guards
      // independently recheck current policy and source authority after approval.
      decisionAttempted = true;
      await runtime.decideOwned(entry.publicId, owner, receipt.id, decision);
    } catch {
      if (!signal.aborted && !this.closed) {
        this.retry(key, retry, decisionAttempted);
      }
    } finally {
      if (this.pending.get(key) === entry) this.pending.delete(key);
      this.changed();
    }
  }
}
