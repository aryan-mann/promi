import { openPrivateSqliteDatabase } from "@promi/runtime/node";
import {
  canonicalSchedule as canonical, ConversationDirectory, Schedules, assertScheduleCheckLeaseRequest,
  type ScheduleProduct, type ScheduleCheckLease, type ScheduleCheckLeaseRequest, type UntilCheckBinding,
} from "@promi/runtime";
import { AgentDoc, context, type Observer, type Observation, type TaskGraph, type Tx } from "@promi/runtime/native";
import { SessionStore } from "../chats/session-store.js";
import { ToolPolicyStore } from "../security/tool-policies.js";
import { ProductConfigStore } from "../config/store.js";
import { TrustedDirectories } from "../filesystem/trusted-directories.js";
import { NativeChildPolicyEpochs } from "../system/subagents/child-policy-epochs.js";
import { ProductChat, rowIdentity } from "../system/product-tools/state.js";
import { HistoryImports } from "../chats/history-intent.js";
import type { NativeScheduleHost } from "./schedule-view.js";

const bg = context.BACKGROUND_CONTEXT;
const denied = () => new Error("Schedule check lease unavailable or revoked");
/** Concrete host wiring ONLY. databaseFile MUST be the actual product DB shared
 * by store/policies (as in NativeChildCallAuthority), never the native task DB.
 * This owner does not authenticate task Models or retain private I/O/registry grants. */
export interface NativeScheduleSourceOwners {
  store: SessionStore;
  policies: ToolPolicyStore;
  config: ProductConfigStore;
  trustedDirectories: TrustedDirectories;
  databaseFile: string;
}
function detached(value: UntilCheckBinding): UntilCheckBinding {
  const s = value.scope;
  return { deadline: value.deadline, selectedConversationId: value.selectedConversationId, productBound: value.productBound,
    scope: { taskId: s.taskId, conversationId: s.conversationId, occurrence: s.occurrence, check: s.check,
      ...(s.productBound ? { productBound: true as const } : {}),
      ...(s.targetConversationId === undefined ? {} : { targetConversationId: s.targetConversationId }),
      ...(s.binding ? { binding: { source: s.binding.source, publicId: s.binding.publicId, identity: s.binding.identity } } : {}) } };
}

/** Real native observations, with bounded early-adoption handling. Observer code
 * compares already-adopted values only; it NEVER reads/calls Harness or SQLite. */
class SelectionFence {
  private controller = new AbortController();
  readonly signal: AbortSignal;
  private cleanups: (() => void)[] = [];
  private checks: (() => void)[] = [];
  private disposed = false;
  private ready = false;
  constructor(signal?: AbortSignal) { this.signal = signal ? AbortSignal.any([signal, this.controller.signal]) : this.controller.signal; }
  revoke = () => { this.controller.abort(); };
  add(close: () => void) { if (this.disposed) close(); else this.cleanups.push(close); }
  check(assert: () => void) { this.checks.push(assert); }
  alive = () => {
    try { this.signal.throwIfAborted(); for (const check of this.checks) check(); this.signal.throwIfAborted(); }
    catch { this.revoke(); throw denied(); }
  };
  activate() { this.alive(); this.ready = true; }
  assertCurrent = () => { if (!this.ready || this.disposed) { this.revoke(); throw denied(); } this.alive(); };
  dispose = () => {
    if (this.disposed) return;
    this.disposed = true; this.revoke();
    for (const close of this.cleanups.splice(0)) { try { close(); } catch { /* Continue real teardown after a failed owner close. */ } }
  };
  async observe<T>(attach: (observer: Observer<T>) => Promise<Observation<T> | undefined>, select: (value: T) => unknown): Promise<T> {
    let initial: string | undefined;
    const early: string[] = [];
    const observation = await attach({
      advance: call => {
        if (call.kind !== "value" || call.retired) { this.revoke(); return; }
        try {
          const next = canonical(select(call.value), 1024 * 1024);
          if (initial === undefined) { if (early.length >= 32) this.revoke(); else early.push(next); }
          else if (next !== initial) this.revoke();
        } catch { this.revoke(); }
      }, end: this.revoke,
    });
    if (!observation) throw denied();
    // If another parallel attachment failed/disposed while this one was opening,
    // detach this actual late handle too. Never leak/rebaseline an unfinished pin.
    this.add(() => observation.detach());
    initial = canonical(select(observation.value), 1024 * 1024);
    if (early.some(next => next !== initial)) this.revoke();
    this.alive(); return observation.value;
  }
}

/** Called ONLY by nativeScheduleProduct's own optional lease method, through the
 * same actual createSchedules factory handoff. Not an unattended execution policy. */
export async function acquireNativeScheduleLease(host: NativeScheduleHost, product: ScheduleProduct,
  request: ScheduleCheckLeaseRequest, ctx: context.Context): Promise<ScheduleCheckLease> {
  assertScheduleCheckLeaseRequest(product, request);
  const sourceOwners = host.sourceOwners;
  const o = sourceOwners && { ...sourceOwners };
  if (!o || !(o.store instanceof SessionStore) || !(o.policies instanceof ToolPolicyStore) ||
      !(o.config instanceof ProductConfigStore) || !(o.trustedDirectories instanceof TrustedDirectories) ||
      typeof o.databaseFile !== "string" || !o.databaseFile || o.databaseFile === ":memory:") throw denied();
  const accepted = detached(request.accepted), scope = accepted.scope, binding = scope.binding;
  if (!accepted.productBound || !scope.productBound || !binding || binding.source !== scope.conversationId ||
      scope.targetConversationId !== accepted.selectedConversationId) throw denied();
  const assertRetained = () => { if (host.assertRetained) host.assertRetained(); else host.assertAdmission(); };
  const fence = new SelectionFence(ctx.abortSignal), engine = request.engine;
  try {
    assertRetained(); fence.alive();
    // Pin concrete SQL/source owners synchronously BEFORE the first observation await.
    // This is a metadata proof: no model lookup, credentials, inference or paid judge.
    // Refuse an absent/native/unknown database before installing SQL epoch
    // triggers. A misspelled host path must not create a pretend policy owner.
    const database = openPrivateSqliteDatabase(o.databaseFile, { readOnly: true });
    try {
      for (const name of ["chats", "product_role_epochs", "security_policy_settings", "chat_security_overrides"]) {
        if (!database.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name)) throw denied();
      }
    } finally { database.close(); }
    const epochs = new NativeChildPolicyEpochs(o.databaseFile); fence.add(() => epochs.close());
    const role = o.store.productRoleEpoch(binding.publicId), row = o.store.get(binding.publicId);
    if (!row || row.archived || o.store.projectForChat(binding.publicId)?.project.archived || rowIdentity(row) !== binding.identity || o.store.productRoleEpoch(binding.publicId) !== role ||
        o.config.unreadable() || o.trustedDirectories.unreadable()) throw denied();
    const policy = `${epochs.stamp(binding.publicId)}:${o.policies.revision()}:${o.policies.chatOverrides(binding.publicId).revision}`;
    o.policies.snapshot(); // Require an actual readable policy owner, not just a caller stamp.
    const config = canonical(o.config.snapshot(), 1024 * 1024);
    const filesystem = o.trustedDirectories.policy(binding.publicId, () => o.store.get(binding.publicId)?.trustedDirectories ?? [], row.cwd);
    const trust = canonical(filesystem.describe(), 1024 * 1024);
    // A real owner publication denotes an incarnation change, even if it restores
    // identical content. Conservative reload revocation is deliberate, not rebaseline.
    fence.add(o.config.subscribe(fence.revoke));
    fence.add(filesystem.subscribe(fence.revoke));
    fence.check(() => {
      assertRetained();
      if (!sourceOwners || host.sourceOwners !== sourceOwners || sourceOwners.store !== o.store || sourceOwners.policies !== o.policies ||
          sourceOwners.config !== o.config || sourceOwners.trustedDirectories !== o.trustedDirectories || sourceOwners.databaseFile !== o.databaseFile) throw denied();
      const current = o.store.get(binding.publicId), visible = host.row(binding.publicId);
      if (!current || current.archived || o.store.projectForChat(binding.publicId)?.project.archived || !visible || rowIdentity(current) !== binding.identity || rowIdentity(visible) !== binding.identity ||
          o.store.productRoleEpoch(binding.publicId) !== role ||
          `${epochs.stamp(binding.publicId)}:${o.policies.revision()}:${o.policies.chatOverrides(binding.publicId).revision}` !== policy ||
          o.config.unreadable() || o.trustedDirectories.unreadable() ||
          canonical(o.config.snapshot(), 1024 * 1024) !== config || canonical(filesystem.describe(), 1024 * 1024) !== trust) throw denied();
    });
    const selected = accepted.selectedConversationId;
    type Directory = Readonly<ReturnType<typeof ConversationDirectory.definition.initial>>;
    const directorySelect = (value: Directory) => value.chats.filter(c => c.publicId === binding.publicId || c.id === selected || c.id === binding.source);
    type Chat = Readonly<ReturnType<typeof ProductChat.definition.initial>>;
    const chatSelect = (value: Chat) => ({ phase: value.phase, publicId: value.publicId, rowIdentity: value.rowIdentity, legacy: value.legacy });
    const selectedSelect = (value: Chat) => ({ ...chatSelect(value), archives: value.archives });
    const graphSelect = (graph: TaskGraph) => {
      const root = graph.tasks[String(scope.taskId)];
      if (!root || root.kind !== "promi.scheduled-return" || root.conversationId !== binding.source || root.owner !== undefined ||
          !root.background || root.abortRequested || root.blocked || root.state.status === "completing" || root.state.phase !== "check") throw denied();
      // Normal child task creation/settlement and root running/waiting scheduling
      // changes must NOT self-revoke the proof. Only root ownership/check phase is pinned.
      return { id: root.id, kind: root.kind, conversationId: root.conversationId, background: root.background, phase: root.state.phase };
    };
    const [directory, current, source] = await Promise.all([
      fence.observe<Directory>(observer => engine.observeDoc(ConversationDirectory, observer, bg), directorySelect),
      fence.observe<Chat>(observer => engine.observeDoc(ProductChat, selected, observer, bg), selectedSelect),
      fence.observe<Chat>(observer => engine.observeDoc(ProductChat, binding.source, observer, bg), chatSelect),
      fence.observe<Readonly<ReturnType<typeof HistoryImports.definition.initial>>>(observer => engine.observeDoc(HistoryImports, observer, bg), value => value.items.filter(item => item.publicId === binding.publicId)),
      fence.observe<Readonly<ReturnType<typeof AgentDoc.definition.initial>>>(observer => engine.observeDoc(AgentDoc, selected, observer, bg), value => value),
      fence.observe(observer => engine.observeTaskGraph(observer, bg), graphSelect),
      fence.observe<Readonly<ReturnType<typeof Schedules.definition.initial>>>(observer => engine.observeDoc(Schedules, binding.source, observer, bg), value => value.items.filter(item => item.task === scope.taskId).map(item => ({ task: item.task, requestId: item.requestId, payload: item.payload, cancelled: item.cancelled, binding: item.binding ?? null }))),
    ]);
    const mapping = directorySelect(directory);
    if (mapping.length !== 1 || mapping[0]!.publicId !== binding.publicId || mapping[0]!.id !== selected ||
        current.phase !== "ready" || source.phase !== "ready" || current.publicId !== binding.publicId || source.publicId !== binding.publicId ||
        current.rowIdentity !== binding.identity || source.rowIdentity !== binding.identity ||
        (selected !== binding.source && !current.archives.includes(binding.source))) throw denied();
    const baseline = canonical(accepted);
    fence.activate();
    const assertTx = async (tx: Tx) => {
      try {
        fence.assertCurrent();
        const actual = await request.read(tx); // SAME factory, on SUPPLIED Tx only.
        if (canonical(actual) !== baseline || await product.resolve(tx, { ...binding }, scope.taskId, "check") !== selected) throw denied();
        fence.assertCurrent();
        // Composes, never replaces native/private/Session final guards. No nested
        // Harness read here or in the assertion called during native serialization.
        tx.addBeforeCommit(fence.assertCurrent);
      } catch { fence.revoke(); throw denied(); }
    };
    // Close all attachment/opening races on the actual native transaction line.
    await engine.commit(tx => assertTx(tx), ctx, { beforeCommit: fence.assertCurrent });
    fence.assertCurrent();
    const publicAccepted = detached(accepted);
    if (publicAccepted.scope.binding) Object.freeze(publicAccepted.scope.binding);
    Object.freeze(publicAccepted.scope); Object.freeze(publicAccepted);
    return Object.freeze({ signal: fence.signal, accepted: publicAccepted, assertCurrent: fence.assertCurrent, assertTx, dispose: fence.dispose });
  } catch { fence.dispose(); throw denied(); }
}
