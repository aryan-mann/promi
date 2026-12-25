import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import {
  computerViewSchema, type ComputerStep, computerCommandSchema, computerCommandResultSchema, computerObservationSchema, computerOpenSchema, computerProviderSchema,
  computerSessionSchema, computerTargetsSchema,
  type ComputerBackendRequest, type ComputerCommand, type ComputerCommandResult, type ComputerOpen,
  type ComputerOpened, type ComputerSession, type ComputerSessionState, type ComputerTarget,
} from "@promi/protocol";
import { AppError } from "../../transport/errors.js";
import { detectImageContentType } from "../../filesystem/local-images.js";
import { computerImageSize } from "./computer-images.js";
import type { PluginComputerProvider } from "../plugins/contributions.js";

export const COMPUTER_LEASE_MS = 60_000;
const SEMANTIC_LEASE_MS = 5 * 60_000;
const IDLE_MS = 10_000;
const CALL_MS = 15_000;
export type ComputerActor = { readonly kind: "human" } | { readonly kind: "agent"; readonly source: string; readonly rootTaskId?: number; readonly semantic?: boolean };
export interface ComputerCaller { readonly plugin: string; readonly label: string; readonly generation: string; }
interface LiveComputer {
  readonly chatId: string;
  readonly actor: ComputerActor;
  readonly provider: PluginComputerProvider;
  readonly token: string;
  readonly session: ComputerSession;
  readonly abort: AbortController;
  readonly running: Set<Promise<unknown>>;
  tail: Promise<void>;
  queued: number;
  lastSequence: number;
  view?: { id: string; labels: Map<string, string> };
  stepPending?: boolean;
  releaseOwner?: () => void;
  idleUntil: number;
  observation?: { id: string; at: number };
  readonly context?: string;
  readonly caller?: ComputerCaller;
}
interface ComputerBrokerOptions {
  providers(): readonly PluginComputerProvider[];
  caller(source: string): ComputerCaller | undefined;
  run(chatId: string, provider: PluginComputerProvider, request: ComputerBackendRequest, signal: AbortSignal): Promise<unknown>;
  confirm(chatId: string, request: ComputerOpen, actor: ComputerActor, signal: AbortSignal, command?: ComputerCommand): Promise<boolean>;
  confirmStep?(chatId: string, session: ComputerSession, step: ComputerStep, signal: AbortSignal, label?: string): Promise<boolean>;
  now?(): number;
  context?(chatId: string): string | undefined;
  changed?(chatId: string): void;
}

/** Volatile host authority. Drivers remain trusted code, not an OS security sandbox. */
export class ComputerBroker {
  private readonly live = new Map<string, LiveComputer>();
  private readonly controllers = new Map<string, string>();
  private readonly retiring = new Map<string, Set<string>>();
  private readonly closing = new Set<Promise<void>>();
  private readonly ended = new Map<string, { record: LiveComputer; phase: "stopping" | "stop-unconfirmed" }>();
  private readonly now: () => number;
  private pending = 0;
  private disposed = false;
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(private readonly options: ComputerBrokerOptions) {
    this.now = options.now ?? Date.now;
    this.timer = setInterval(() => this.reconcile(), 1000);
    this.timer.unref();
  }
  providers() { return this.options.providers().map((provider) => computerProviderSchema.parse(provider.public)); }

  async targets(chatId: string, plugin: string, id: string, signal: AbortSignal): Promise<ComputerTarget[]> {
    const provider = this.provider(plugin, id);
    const result = await this.run(chatId, provider, { operation: "targets" }, signal);
    this.current(provider);
    const targets = computerTargetsSchema.parse(result).targets;
    if (new Set(targets.map((target) => target.id)).size !== targets.length) throw denied();
    return targets;
  }

  async open(chatId: string, input: ComputerOpen, actor: ComputerActor, signal: AbortSignal): Promise<ComputerOpened> {
    const request = computerOpenSchema.parse(input);
    const context = this.options.context?.(chatId);
    const retired = [...this.retiring.values()].reduce((count, ids) => count + ids.size, 0);
    if (this.disposed || this.pending + this.live.size + retired >= 50) throw new AppError("busy", "Too many computer connections are open");
    const provider = this.provider(request.plugin, request.provider);
    const resolvedCaller = actor.kind === "agent" ? this.options.caller(actor.source) : undefined;
    const caller = resolvedCaller ? Object.freeze({ ...resolvedCaller }) : undefined;
    this.assertCaller(actor, caller);
    if (actor.kind === "agent" && request.scopes.includes("agent-input") && !request.scopes.includes("agent-observe")) throw denied();
    for (const scope of request.scopes) {
      if ((actor.kind === "human") !== (scope === "view" || scope === "human-input")) throw denied();
      const capability = scope === "view" ? "stream" : scope === "agent-observe" ? "observe" : "input";
      if (!provider.public.capabilities.includes(capability)) throw denied();
    }
    Object.freeze(request.target); Object.freeze(request.scopes); Object.freeze(request);
    const owner = Object.freeze({ ...actor });
    this.pending++;
    let record: LiveComputer | undefined;
    try {
      // The renderer/model cannot invent a device identity, display transform or consent label.
      await this.validateTarget(chatId, provider, request.target, signal, owner);
      this.assertCaller(owner, caller);
      if (!await this.options.confirm(chatId, request, owner, signal)) throw denied();
      signal.throwIfAborted();
      this.current(provider);
      this.assertCaller(owner, caller);
      if (this.disposed || (owner.kind === "agent" && context !== this.options.context?.(chatId))) throw denied();
      await this.validateTarget(chatId, provider, request.target, signal, owner);
      signal.throwIfAborted();
      this.current(provider);
      this.assertCaller(owner, caller);
      if (this.disposed || (owner.kind === "agent" && context !== this.options.context?.(chatId))) throw denied();
      const controls = request.scopes.some((scope) => scope === "human-input" || scope === "agent-input");
      if (this.retiring.has(backendKey(provider, request.target))) throw new AppError("busy", "This computer has not stopped cleanly. Stop its helper before reconnecting.");
      if (controls && this.controllers.has(request.target.deviceId)) throw new AppError("busy", "Someone already controls this computer. Give back control first.");
      const session = computerSessionSchema.parse({ id: randomUUID(), plugin: request.plugin, provider: request.provider,
        target: request.target, scopes: request.scopes, expiresAt: this.now() + (owner.kind === "agent" && owner.semantic ? SEMANTIC_LEASE_MS : COMPUTER_LEASE_MS) });
      Object.freeze(session.target); Object.freeze(session.scopes); Object.freeze(session);
      record = { chatId, actor: owner, provider, session, token: randomBytes(32).toString("base64url"), abort: new AbortController(),
        running: new Set(), tail: Promise.resolve(), queued: 0, lastSequence: 0,
        idleUntil: session.expiresAt, ...(owner.kind === "agent" ? { context, caller } : {}) };
      this.live.set(session.id, record);
      if (controls) this.controllers.set(request.target.deviceId, session.id);
      this.options.changed?.(chatId);
      const result = await this.run(chatId, provider, { operation: "open", session }, AbortSignal.any([signal, record.abort.signal]), record);
      this.assertLive(record);
      if (!equal(computerSessionSchema.parse(result), session)) throw denied();
      if (owner.kind === "human") record.idleUntil = this.now() + IDLE_MS;
      return { session: computerSessionSchema.parse(session), accessToken: record.token };
    } catch (error) { if (record) this.end(record); throw error; }
    finally { this.pending--; }
  }

  async callHuman(chatId: string, id: string, token: string, input: ComputerCommand, signal: AbortSignal): Promise<ComputerCommandResult> {
    const record = this.get(chatId, id);
    if (record.actor.kind !== "human" || !sameToken(record.token, token)) throw denied();
    return this.call(record, computerCommandSchema.parse(input), signal);
  }
  async callAgent(chatId: string, source: string, id: string, input: ComputerCommand, signal: AbortSignal, rootTaskId?: number): Promise<ComputerCommandResult> {
    const record = this.get(chatId, id);
    if (record.actor.kind !== "agent" || record.actor.source !== source) throw denied();
    if (record.actor.rootTaskId !== rootTaskId) throw denied();
    const command = computerCommandSchema.parse(input);
    if (record.actor.semantic && command.operation !== "close") throw denied();
    if (command.operation === "input") {
      this.assertLive(record);
      if (!record.session.scopes.includes("agent-input")) throw denied();
      Object.freeze(command.input); Object.freeze(command);
      const approved = await this.options.confirm(chatId, { plugin: record.session.plugin, provider: record.session.provider,
        target: record.session.target, scopes: record.session.scopes, purpose: "Approve this specific assistant action" },
      record.actor, AbortSignal.any([signal, record.abort.signal]), command);
      if (!approved) { this.end(record); throw denied(); }
    }
    return this.call(record, command, signal);
  }

  bindOwner(chatId: string, id: string, owner: AbortSignal, dispose: () => void) {
    const record = this.get(chatId, id);
    const end = () => this.end(record);
    record.releaseOwner = () => { owner.removeEventListener("abort", end); dispose(); };
    owner.addEventListener("abort", end, { once: true });
    if (owner.aborted) { end(); throw denied(); }
  }

  /** A semantic control belongs to one view. Unlike an absolute pixel, a reference
   * must be resolved and revalidated by the adapter AFTER the approval wait. */
  async step(chatId: string, source: string, id: string, step: ComputerStep, signal: AbortSignal, rootTaskId: number) {
    const record = this.get(chatId, id);
    this.assertLive(record);
    if (record.actor.kind !== "agent" || record.actor.source !== source || record.actor.rootTaskId !== rootTaskId || !record.actor.semantic || record.stepPending
      || !record.session.scopes.includes("agent-observe")) throw denied();
    if (step.kind !== "inspect" && (step.view !== record.view?.id || !record.session.scopes.includes("agent-input")
      || this.controllers.get(record.session.target.deviceId) !== id)) throw denied();
    const label = "ref" in step ? record.view?.labels.get(step.ref) : undefined;
    if ("ref" in step && label === undefined) throw denied();
    record.stepPending = true;
    delete record.view;
    const cancel = AbortSignal.any([signal, record.abort.signal]);
    try {
      Object.freeze(step);
      if (step.kind !== "inspect" && !await this.options.confirmStep?.(chatId, record.session, step, cancel, label)) throw denied();
      cancel.throwIfAborted(); this.assertLive(record);
      const value = await this.run(chatId, record.provider, { operation: "step", session: record.session, step }, cancel, record);
      cancel.throwIfAborted(); this.assertLive(record);
      const view = computerViewSchema.parse(value);
      if (view.image) {
        if (step.kind !== "inspect" || !step.screenshot) throw denied();
        const { data, mimeType } = view.image, bytes = Buffer.from(data, "base64");
        const size = computerImageSize(bytes, mimeType);
        if (bytes.length > 2_000_000 || bytes.toString("base64") !== data || detectImageContentType(bytes) !== mimeType || !size
          || !size.width || !size.height || size.width > 16384 || size.height > 16384 || size.width * size.height > 32 * 1024 * 1024) throw denied();
      }
      const labels = new Map(view.controls.map(({ ref, label }) => [ref, label]));
      if (labels.size !== view.controls.length) throw denied();
      record.view = { id: view.view, labels };
      return view;
    } catch (error) { this.end(record); throw error; }
    finally { record.stepPending = false; }
  }

  private call(record: LiveComputer, command: ComputerCommand, signal: AbortSignal): Promise<ComputerCommandResult> {
    try { this.assertLive(record); } catch (error) { this.end(record); return Promise.reject(error); }
    if (command.operation === "close") { this.end(record); return Promise.resolve({ operation: "close", closed: true }); }
    // Refuse scope mistakes before queueing, without turning a view grant into input authority.
    if (command.operation === "signal" && !record.session.scopes.includes("view")) return Promise.reject(denied());
    if (command.operation === "observe" && !record.session.scopes.includes("agent-observe")) return Promise.reject(denied());
    if (command.operation === "input" && !record.session.scopes.includes(record.actor.kind === "human" ? "human-input" : "agent-input")) return Promise.reject(denied());
    if (record.queued >= 32) { this.end(record); return Promise.reject(new AppError("busy", "Too many computer actions are waiting")); }
    record.queued++;
    const task = record.tail.then(async () => {
      signal.throwIfAborted();
      return this.execute(record, command, signal);
    }).finally(() => { record.queued--; });
    record.tail = task.then(() => undefined, () => undefined);
    const combined = AbortSignal.any([signal, record.abort.signal]);
    return abortable(task, combined, () => this.end(record));
  }

  private async execute(record: LiveComputer, command: ComputerCommand, signal: AbortSignal): Promise<ComputerCommandResult> {
    try { this.assertLive(record); } catch (error) { this.end(record); throw error; }
    if (command.operation === "input") {
      if (this.controllers.get(record.session.target.deviceId) !== record.session.id
        || command.sequence !== record.lastSequence + 1 || command.generation !== record.session.target.generation) throw denied();
      if (record.actor.kind === "agent" && (!record.observation || command.observationId !== record.observation.id || this.now() - record.observation.at > 5000)) throw denied();
      if ("x" in command.input && (command.input.x >= record.session.target.width || command.input.y >= record.session.target.height)) throw denied();
      record.lastSequence = command.sequence;
      delete record.observation;
    }
    try {
      const result = await this.run(record.chatId, record.provider, { ...command, session: record.session }, AbortSignal.any([signal, record.abort.signal]), record);
      this.assertLive(record);
      const checked = computerCommandResultSchema.parse(result);
      if (checked.operation !== command.operation) throw denied();
      if (checked.operation === "status") {
        if (!equal(checked.session, record.session)) throw denied();
        record.idleUntil = this.now() + (record.actor.kind === "human" ? IDLE_MS : COMPUTER_LEASE_MS);
      }
      if (checked.operation === "observe") {
        const observation = computerObservationSchema.parse(checked.observation);
        const bytes = Buffer.from(observation.data, "base64");
        const size = computerImageSize(bytes, observation.mimeType);
        if (detectImageContentType(bytes) !== observation.mimeType || !size || size.width !== observation.target.width || size.height !== observation.target.height
          || bytes.length > 2_000_000 || !equal(observation.target, record.session.target)
          || observation.capturedAt > this.now() + 1000 || this.now() - observation.capturedAt > 5000 || bytes.toString("base64") !== observation.data) throw denied();
        record.observation = { id: observation.id, at: observation.capturedAt };
      }
      return checked;
    } catch (error) { this.end(record); throw error; }
  }

  sessions(chatId: string): ComputerSessionState[] {
    this.reconcile();
    return [
      ...[...this.live.values()].filter((record) => record.chatId === chatId)
        .map((record): ComputerSessionState => ({ session: computerSessionSchema.parse(record.session), actor: record.actor.kind, phase: "active" })),
      ...[...this.ended.values()].filter(({ record }) => record.chatId === chatId)
        .map(({ record, phase }): ComputerSessionState => ({ session: computerSessionSchema.parse(record.session), actor: record.actor.kind, phase })),
    ];
  }
  stop(chatId: string, id: string): void { const record = this.live.get(id); if (record?.chatId === chatId) this.end(record); }
  reconcile(): void { for (const record of this.live.values()) { try { this.assertLive(record); } catch { this.end(record); } } }
  closePlugin(plugin: string): void { for (const record of this.live.values()) if (record.session.plugin === plugin || record.caller?.plugin === plugin) this.end(record); }
  closeAgents(chatId: string): void { for (const record of this.live.values()) if (record.chatId === chatId && record.actor.kind === "agent") this.end(record); }
  closeChat(chatId: string): void { for (const record of this.live.values()) if (record.chatId === chatId) this.end(record); }
  revokeAll(): void { for (const record of this.live.values()) this.end(record); }
  dispose(): void { this.disposed = true; clearInterval(this.timer); this.revokeAll(); }
  async waitForStops(): Promise<void> { await Promise.allSettled([...this.closing]); }

  private get(chatId: string, id: string): LiveComputer { const record = this.live.get(id); if (!record || record.chatId !== chatId) throw denied(); return record; }
  private provider(plugin: string, id: string): PluginComputerProvider {
    const provider = this.options.providers().find((item) => item.public.plugin === plugin && item.public.id === id);
    if (!provider) throw denied();
    return provider;
  }
  private current(provider: PluginComputerProvider): void {
    const current = this.provider(provider.public.plugin, provider.public.id);
    if (current.packageSource !== provider.packageSource || current.public.generation !== provider.public.generation) throw denied();
  }
  private assertLive(record: LiveComputer): void {
    if (this.disposed || this.live.get(record.session.id) !== record || record.abort.signal.aborted || this.now() >= record.session.expiresAt || this.now() >= record.idleUntil) throw denied();
    this.current(record.provider);
    this.assertCaller(record.actor, record.caller);
    if (record.actor.kind === "agent" && record.context !== this.options.context?.(record.chatId)) throw denied();
  }
  private assertCaller(actor: ComputerActor, caller: ComputerCaller | undefined): void {
    if (actor.kind === "human") return;
    const current = this.options.caller(actor.source);
    if (!caller || !current || current.plugin !== caller.plugin || current.generation !== caller.generation) throw denied();
  }
  private async validateTarget(chatId: string, provider: PluginComputerProvider, target: ComputerTarget, signal: AbortSignal, actor: ComputerActor): Promise<void> {
    // Private proposals must never appear in the viewer/other plugins' target lists.
    const current = actor.kind === "agent" && actor.semantic
      ? computerTargetsSchema.parse(await this.run(chatId, provider, { operation: "resolve", targetId: target.id }, signal)).targets
      : await this.targets(chatId, provider.public.plugin, provider.public.id, signal);
    if (!current.some((candidate) => equal(candidate, target))) throw denied();
  }
  private end(record: LiveComputer): void {
    if (this.live.get(record.session.id) !== record) return;
    this.live.delete(record.session.id);
    record.abort.abort();
    record.releaseOwner?.();
    const key = backendKey(record.provider, record.session.target);
    this.ended.set(record.session.id, { record, phase: "stopping" });
    const ids = this.retiring.get(key) ?? new Set<string>();
    ids.add(record.session.id); this.retiring.set(key, ids);
    // Keep the controller reservation until real outstanding work AND close acknowledge stopping.
    // A non-cooperating driver quarantines the target instead of admitting a replacement controller.
    const cleanup = this.finish(record, key);
    this.closing.add(cleanup);
    void cleanup.finally(() => this.closing.delete(cleanup));
    this.options.changed?.(record.chatId);
  }
  private async finish(record: LiveComputer, key: string): Promise<void> {
    try {
      await abortable(Promise.allSettled([...record.running]), AbortSignal.timeout(2000));
      const result = computerCommandResultSchema.parse(await this.run(record.chatId, record.provider,
        { operation: "close", session: record.session }, AbortSignal.timeout(record.actor.kind === "agent" && record.actor.semantic ? 10000 : 2000), record));
      if (result.operation !== "close") throw denied();
      if (this.controllers.get(record.session.target.deviceId) === record.session.id) this.controllers.delete(record.session.target.deviceId);
      const ids = this.retiring.get(key);
      ids?.delete(record.session.id);
      if (ids?.size === 0) this.retiring.delete(key);
      this.ended.delete(record.session.id);
    } catch {
      const ended = this.ended.get(record.session.id);
      if (ended) ended.phase = "stop-unconfirmed";
      // Keep the target quarantined; no native diagnostics or false physical-stop confirmation.
    } finally { this.options.changed?.(record.chatId); }
  }
  private async run(chatId: string, provider: PluginComputerProvider, request: ComputerBackendRequest, signal: AbortSignal, record?: LiveComputer): Promise<unknown> {
    signal.throwIfAborted();
    const timeout = request.operation === "step" ? 30000 : request.operation === "open" ? Math.max(1, Math.min(COMPUTER_LEASE_MS, request.session.expiresAt - this.now())) : CALL_MS;
    const combined = AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
    const actual = Promise.resolve().then(() => {
      combined.throwIfAborted();
      if (request.operation !== "close") { if (record) this.assertLive(record); else this.current(provider); }
      return this.options.run(chatId, provider, request, combined);
    });
    record?.running.add(actual);
    void actual.finally(() => record?.running.delete(actual)).catch(() => undefined);
    return abortable(actual, combined);
  }
}
function backendKey(provider: PluginComputerProvider, target: ComputerTarget): string { return JSON.stringify([provider.packageSource, provider.public.id, target.id]); }
function equal(left: unknown, right: unknown): boolean { return JSON.stringify(left) === JSON.stringify(right); }
function denied(): AppError { return new AppError("invalid_request", "Computer access ended or was not approved. Connect again to continue."); }
function sameToken(left: string, right: string): boolean { const a = Buffer.from(left), b = Buffer.from(right); return a.length === b.length && timingSafeEqual(a, b); }
async function abortable<T>(task: Promise<T>, signal: AbortSignal, onAbort?: () => void): Promise<T> {
  let stop: () => void = () => undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    stop = () => { onAbort?.(); reject(new Error("Computer operation ended")); };
    if (signal.aborted) stop(); else signal.addEventListener("abort", stop, { once: true });
  });
  try { return await Promise.race([task, aborted]); }
  finally { signal.removeEventListener("abort", stop); }
}
