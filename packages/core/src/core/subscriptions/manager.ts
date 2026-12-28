import { randomUUID } from "node:crypto";
import type { PauseSubscription, SubscriptionCardState } from "@promi/protocol";
import { createEventFilter } from "@promi/runtime";
import { z } from "zod";
import type { LifecycleGate } from "../lifecycle/gate.js";
import type { SessionStore } from "../chats/session-store.js";
import type { NativePromiService } from "../chats/service.js";
import type { NativePluginManager } from "../system/plugins/manager.js";
import type { NativePluginSource } from "../system/plugins/contract.js";
import { rowIdentity } from "../system/product-tools/state.js";
import { matchesLegacyBundlePin, subscriptionPin } from "./source-pin.js";
import { redactSecrets } from "../security/judge.js";
import { openSubscriptionRead, SubscriptionReadError } from "../vault/subscription-read.js";
import type { CredentialVault } from "../vault/store.js";
import { due, SubscriptionStore, type Subscription } from "./store.js";
import type { Request } from "./parameters.js";

const page = z.object({ cursor: z.string().min(1).max(1024), events: z.array(z.object({
  id: z.string().min(1).max(160), event: z.json(),
})).max(50) });
const fresh = { cursor: null, pending: null };
const defaults = { afterQuiet: 10000, maxWait: 60000, cooldown: 30000, maxEvents: 20 };
function settings(input: Extract<Request, { action: "create" | "update" }>, old?: Subscription) {
  const w = input.wake, prior = old?.wake ?? defaults;
  return {
    name: input.name ?? old?.name ?? "", filter: input.filter ?? old?.filter ?? "",
    instruction: input.instruction ?? old?.instruction ?? "", mode: input.mode ?? old?.mode ?? "test",
    expiresAt: input.durationSeconds === undefined ? old?.expiresAt ?? null : input.durationSeconds === null ? null : Date.now() + input.durationSeconds * 1000,
    wake: { afterQuiet: w?.quietSeconds === undefined ? prior.afterQuiet : w.quietSeconds * 1000,
      maxWait: w?.maxWaitSeconds === undefined ? prior.maxWait : w.maxWaitSeconds * 1000,
      cooldown: w?.cooldownSeconds === undefined ? prior.cooldown : w.cooldownSeconds * 1000,
      maxEvents: w?.maxEvents ?? prior.maxEvents },
  };
}
function expired(s: Subscription) { return s.expiresAt !== null && s.expiresAt <= Date.now(); }
function sanitized(event: unknown) {
  const text = JSON.stringify(event, (key, value) => {
    if (/^(?:access[_-]?token|authorization|password|cookie|api[_-]?key|secret|token)$/iu.test(key)) return "[REDACTED]";
    return typeof value === "string" ? redactSecrets(value) : value;
  });
  if (text.length > 8192) throw new Error("Event too large");
  return JSON.parse(text);
}

/** An unresponsive reader must not prevent shutdown. Disposing its grant also
 * prevents later reads and acceptance if plugin code ignores the abort. */
async function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let abort = () => {};
  const stopped = new Promise<never>((_, reject) => {
    abort = () => reject(new Error("Poll cancelled"));
    if (signal.aborted) abort(); else signal.addEventListener("abort", abort, { once: true });
  });
  try { return await Promise.race([work, stopped]); }
  finally { signal.removeEventListener("abort", abort); }
}

type Host = {
  store: SessionStore; service: NativePromiService; plugins: NativePluginManager; vault: CredentialVault;
  lifecycle: LifecycleGate; accepting(): boolean; diagnostic(): void; changed?(): void;
};
type Grant = Awaited<ReturnType<typeof openSubscriptionRead>>;

/** Polling runs outside all tool tasks. SQLite owns intake; only Pi owns review execution. */
export class Subscriptions {
  private readonly store: SubscriptionStore;
  private readonly filter = createEventFilter();
  private readonly status = new Map<string, { next: number; error?: SubscriptionReadError["code"] | "poll-failed"; failures: number }>();
  private readonly running = new Map<string, { stop: AbortController; done: Promise<void> }>();
  private timer?: NodeJS.Timeout;
  private unsubscribe?: () => void;
  private readonly retryDelivery = new Map<string, number>();
  private lastChat?: string;
  private closed = false;
  constructor(path: string, private readonly host: Host) { this.store = new SubscriptionStore(path); }

  private pin(source: NativePluginSource) {
    const { plugins } = this.host;
    const bundled = plugins.origin(source.plugin) === "built-in";
    const config = plugins.configuration(source.plugin);
    return { bundled, config, fingerprint: subscriptionPin(source, config, bundled) };
  }
  private source(s: Subscription) {
    const registration = this.host.plugins.eventSources().get(s.source);
    if (!registration) return;
    const { bundled, config, fingerprint } = this.pin(registration.source);
    if (s.fingerprint === fingerprint || (bundled && matchesLegacyBundlePin(s.fingerprint, registration.source, config))) {
      return { ...registration, fingerprint };
    }
  }
  private watchStatus(s: Subscription): SubscriptionCardState["status"] {
    if (expired(s)) return "expired";
    if (s.paused) return "paused";
    if (!this.source(s)) return "source-unavailable-or-changed";
    return this.status.get(s.id)?.error ?? (s.cursor === null ? "awaiting-baseline" : "listening");
  }
  /** A renderer read never opens a grant, runs a filter or asks a plugin to poll. */
  cards(chat: string): SubscriptionCardState[] {
    if (this.closed) return [];
    const row = this.host.store.get(chat);
    if (!row || !this.available(chat)) return [];
    const identity = rowIdentity(row);
    return this.store.forChat(chat, identity).map(s => {
      const status = this.watchStatus(s), state = this.status.get(s.id);
      return { id: s.id, revision: s.revision, name: s.name, source: s.source, params: s.params,
        mode: s.mode, filtered: !!s.filter.trim(), pending: s.pending?.count ?? 0, expiresAt: s.expiresAt,
        status, retryAt: state?.error === status ? state.next : null };
    });
  }
  pauseFromCard(chat: string, { id, revision }: PauseSubscription) {
    return this.host.lifecycle.fresh(async () => {
      this.request(chat, { action: "pause", id }, () => {
        const current = this.store.get(chat, id);
        if (!current || current.revision !== revision || current.paused || expired(current) || !this.available(chat, current.identity)) {
          throw new Error("This watch changed. Check its current status.");
        }
      });
    }, "Pause subscription");
  }
  private describe(s: Subscription) {
    return { id: s.id, name: s.name, source: s.source, params: s.params, mode: s.mode, filter: s.filter, instruction: s.instruction,
      wake: { quietSeconds: s.wake.afterQuiet / 1000, maxWaitSeconds: s.wake.maxWait / 1000,
        cooldownSeconds: s.wake.cooldown / 1000, maxEvents: s.wake.maxEvents }, expiresAt: s.expiresAt,
      pending: s.pending?.count ?? 0, status: this.watchStatus(s) };
  }
  request(chat: string, input: Request, check: () => void) {
    const row = this.host.store.get(chat);
    if (!row || !this.available(chat) || this.closed) throw new Error("Subscriptions require an active, lasting chat");
    const identity = rowIdentity(row);
    check();
    if (input.action === "sources") return [...this.host.plugins.eventSources()].map(([source, { definition }]) => ({
      source, description: definition.description, intervalMs: definition.intervalMs, keyed: definition.keyed,
    }));
    if (input.action === "list") return this.store.forChat(chat, identity).map(s => this.describe(s));
    if (input.action === "create") {
      const registration = this.host.plugins.eventSources().get(input.source);
      if (!registration) throw new Error("Unknown event source. Check subscriptions sources.");
      const params = z.record(z.string(), z.json()).parse(input.params);
      let valid = false;
      try { valid = registration.definition.validate(structuredClone(params)) === true; } catch { /* no plugin errors in model output */ }
      if (!valid || JSON.stringify(params).length > 4096) throw new Error("Invalid source parameters. Check subscriptions sources.");
      const s: Subscription = { id: randomUUID(), chat, identity, source: input.source, fingerprint: this.pin(registration.source).fingerprint,
        params, ...settings(input), paused: false, ...fresh, revision: 1, lastWake: 0 };
      check(); this.store.add(s); this.host.changed?.();
      return this.describe(s);
    }
    if (!("id" in input)) throw new Error("Unknown operation");
    const s = this.store.get(chat, input.id);
    if (!s || s.identity !== identity) throw new Error("Unknown subscription in this chat");
    if (input.action === "history") return this.store.history(s, input.limit ?? 10, input.cursor);
    if (input.action === "resume" && !s.paused) return this.describe(s);
    const next = { ...s, revision: s.revision + 1, ...fresh };
    if (input.action === "update") Object.assign(next, settings(input, s));
    else next.paused = input.action === "pause";
    check(); this.running.get(chat)?.stop.abort(); this.status.delete(s.id); this.retryDelivery.delete(s.id);
    this.store.edit(chat, s.id, input.action === "cancel" ? undefined : next);
    this.host.changed?.();
    return input.action === "cancel" ? { cancelled: s.id } : this.describe(next);
  }
  private available(chat: string, identity?: string) {
    const row = this.host.store.get(chat);
    return this.host.accepting() && row && !row.archived && !row.temporary && (!identity || rowIdentity(row) === identity) && !this.host.store.projectForChat(chat)?.project.archived;
  }
  private guard(s: Subscription, signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.closed || !this.available(s.chat, s.identity) || expired(s) || s.paused || this.store.get(s.chat, s.id)?.revision !== s.revision) throw new Error("Subscription inactive");
  }
  private async open(s: Subscription, signal: AbortSignal) {
    this.guard(s, signal);
    const reader = this.source(s);
    if (!reader) throw new Error("Source changed");
    const { plugins, vault } = this.host;
    const grant: Grant = reader.definition.keyed ? await openSubscriptionRead(plugins, vault, reader.source, signal) : {
      ...plugins.captureSource(reader.source), getJSON: async () => { throw new Error("No credential grant"); },
    };
    return { reader, grant };
  }
  private async poll(s: Subscription, signal: AbortSignal) {
    const { reader, grant } = await this.open(s, signal);
    try {
      this.guard(s, signal); grant.assertCurrent();
      const result = page.parse(await abortable(reader.definition.poll({
        cursor: s.cursor, signal, params: structuredClone(s.params), getJSON: grant.getJSON,
      }), signal));
      if (s.cursor === null && result.events.length) throw new Error("Expected a baseline");
      const events = result.events.map(item => ({ id: item.id, event: sanitized(item.event) }));
      const decisions = await this.filter.evaluate(s.filter, events.map(e => e.event), signal);
      this.guard(s, signal); grant.assertCurrent();
      // Upgrade a legacy pin only after a successful, authorized poll, even on a quiet channel.
      if (events.length || result.cursor !== s.cursor || reader.fingerprint !== s.fingerprint) {
        this.store.ingest(s, result.cursor, events.map((e, i) => ({ ...e, decision: decisions[i]! })), Date.now(), reader.fingerprint);
      }
      const recovered = this.status.get(s.id)?.error;
      this.status.set(s.id, { next: Date.now() + reader.definition.intervalMs, failures: 0 });
      if (recovered || !s.cursor || (s.mode === "live" && decisions.includes("match"))) this.host.changed?.();
    } finally { grant.dispose(); }
  }
  private async publish(candidates: Subscription[], signal: AbortSignal) {
    const first = candidates[0]!;
    const saved = this.store.outbox(first.chat);
    const group: Subscription[] = [];
    if (!await this.host.service.subscriptionIdle(first.chat)) return;
    const grants: Grant[] = [];
    try {
      for (const s of candidates) {
        try {
          grants.push((await this.open(s, signal)).grant);
          group.push(s);
        } catch {
          signal.throwIfAborted();
          // Never change the membership of a batch with an uncertain receipt.
          if (saved) throw new Error("Batch temporarily unavailable");
          this.retryDelivery.set(s.id, Date.now() + 15000);
        }
      }
      if (!group.length) return;
      const check = () => { group.forEach((s, i) => { this.guard(s, signal); grants[i]!.assertCurrent(); }); };
      check();
      const batch = saved ?? this.store.prepare(first.chat, group);
      await this.host.service.subscriptionNote(batch, check);
      this.store.delivered(batch, Date.now());
      this.host.changed?.();
      for (const s of group) this.retryDelivery.delete(s.id);
    } finally { for (const grant of grants) grant.dispose(); }
  }
  private ready(s: Subscription, now: number) {
    return due(s, now) && (this.retryDelivery.get(s.id) ?? 0) <= now;
  }
  private async process(chat: string, all: Subscription[], signal: AbortSignal) {
    for (const s of all) if (expired(s)) {
      this.store.edit(chat, s.id, { ...s, ...fresh, paused: true, revision: s.revision + 1 });
      this.host.changed?.();
    }
    const saved = this.store.outbox(chat);
    const active = all.filter(s => !expired(s));
    const waiting = saved ? active.filter(s => saved.members.some(m => m.id === s.id && m.revision === s.revision))
      : active.filter(s => this.ready(s, Date.now()));
    if (waiting.length && waiting.every(s => this.ready(s, Date.now())) && (!saved || waiting.length === saved.members.length)) {
      try { await this.publish(waiting, signal); }
      catch {
        if (signal.aborted) return;
        for (const s of waiting) this.retryDelivery.set(s.id, Date.now() + 15000);
        this.host.diagnostic();
      }
    }
    // No new events may join a batch between its native admission and receipt recovery.
    const frozen = this.store.outbox(chat);
    for (const s of active) {
      const state = this.status.get(s.id);
      if (signal.aborted || (state && state.next > Date.now()) || frozen?.members.some(m => m.id === s.id)) continue;
      try { await this.poll(s, AbortSignal.any([signal, AbortSignal.timeout(45000)])); }
      catch (error) {
        if (signal.aborted) return;
        const failures = Math.min(6, (state?.failures ?? 0) + 1);
        const reason = error instanceof SubscriptionReadError ? error.code : "poll-failed";
        const backoff = Math.max(this.source(s)?.definition.intervalMs ?? 5000, reason === "rate-limited" ? 60000 : 0, 5000 * 2 ** (failures - 1));
        this.status.set(s.id, { next: Date.now() + backoff, failures, error: reason });
        this.host.changed?.();
      }
    }
  }
  start() {
    if (this.timer || this.closed) return;
    this.unsubscribe = this.host.lifecycle.subscribe(() => {
      if (!this.host.lifecycle.accepting) for (const work of this.running.values()) work.stop.abort();
    });
    this.timer = setInterval(() => {
      if (!this.host.accepting()) return;
      try {
        const now = Date.now(), rows = this.store.all();
        const ids = new Set(rows.map(s => s.id));
        for (const map of [this.status, this.retryDelivery]) for (const id of map.keys()) if (!ids.has(id)) map.delete(id);
        // Round robin across chats. At most four simultaneous pages/VMs, one per chat.
        const chats = [...new Set(rows.filter(s => !s.paused).map(s => s.chat))];
        const start = this.lastChat ? chats.indexOf(this.lastChat) + 1 : 0;
        for (const chat of [...chats.slice(start), ...chats.slice(0, start)]) {
          if (this.running.size >= 4) break;
          if (this.running.has(chat)) continue;
          const active = rows.filter(s => s.chat === chat && !s.paused);
          if (!active.some(s => expired(s) || this.ready(s, now) || (this.status.get(s.id)?.next ?? 0) <= now)) continue;
          if (!this.available(chat, active[0]!.identity)) continue;
          this.lastChat = chat;
          const stop = new AbortController();
          const done = this.host.lifecycle.fresh(() => this.process(chat, active, stop.signal), "Event subscriptions")
            .catch(() => { if (!stop.signal.aborted) this.host.diagnostic(); })
            .finally(() => { this.running.delete(chat); });
          this.running.set(chat, { stop, done });
        }
      } catch { this.host.diagnostic(); }
    }, 1000);
    this.timer.unref();
    this.host.changed?.();
  }
  async close() {
    this.closed = true; this.unsubscribe?.(); clearInterval(this.timer);
    for (const work of this.running.values()) work.stop.abort();
    await this.filter.close();
    await Promise.all([...this.running.values()].map(work => work.done));
    this.store.close();
  }
}
