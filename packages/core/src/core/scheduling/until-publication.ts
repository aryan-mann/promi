import { canonicalSchedule as canonical } from "@promi/runtime";
import { context, NestedCallDoc, ToolTask, type Harness, type HookApi, type Observation,
  type Observer, type TaskGraph, type TaskId, type ConversationId, type Tx } from "@promi/runtime/native";
import type { NativePrivateAuthority } from "../vault/private-authority.js";
import type { NativePrivatePublication } from "../vault/private-publication-proof.js";

const bg = context.BACKGROUND_CONTEXT;
const denied = () => new Error("Original until publication unavailable or revoked");
type Edge = { id: TaskId; parent: TaskId; key: string; result?: string; retired?: true; normalRetirement?: true };
type Entry = { proof: NativePrivatePublication; edges: Edge[]; conversation: ConversationId; ready: boolean };

/** PRIVATE composition owned by ONE original check lease. Not an issuer, allowlist,
 * ownership resolver or recovery API. Entries contain source-only proofs and native
 * edge IDs, never Models, ToolExecutionApi, fetch or private-operation factories.
 * Caller must first prove the actual indexed task and its exact Models bearer.
 */
export class NativeUntilPublication {
  private readonly entries = new Map<TaskId, Entry>();
  private readonly closes: (() => void)[] = [];
  private closed = false;
  private complete = false;
  observers = 0;
  constructor(private readonly engine: Harness, private readonly owner: NativePrivateAuthority,
    private readonly root: () => TaskId | undefined, private readonly revoke: () => void,
    private readonly active: Set<TaskId>, private readonly limit: number) {
    // Native commit notifications precede the waits they wake. No reads/reentry:
    // require retirement in the SAME stored commit as the original parent's
    // successful terminal settlement, not deletion while live followed by success.
    const observation = engine.observeCommits({ advance: publication => {
      try {
        for (const change of publication.changes) {
          if (change.type !== "document" || change.kind !== "retire" || change.record.kind !== NestedCallDoc.definition.kind || change.record.scope.kind !== "task") continue;
          const parent = change.record.scope.taskId, key = change.record.key;
          const matching = [...this.entries.values()].flatMap(entry => entry.edges).filter(edge => edge.parent === parent && edge.key === key);
          if (!matching.length) continue;
          if (!publication.changes.some(c => c.type === "task" && c.value.id === parent && !c.value.abortRequested &&
              c.value.state.status === "terminal" && c.value.state.outcome.status === "completed")) throw denied();
          for (const edge of matching) edge.normalRetirement = true;
        }
      } catch { this.fail(); }
    }, end: this.fail });
    this.observers++; this.add(() => { this.observers--; observation.detach(); });
  }

  private add(close: () => void) { if (this.closed) close(); else this.closes.push(close); }
  private fail = () => { this.dispose(); this.revoke(); };
  private alive() { if (this.closed) throw denied(); }
  assertCurrent = () => {
    try {
      this.alive();
      for (const entry of this.entries.values()) {
        entry.proof.signal.throwIfAborted();
        // A public seal is NOT success. Before the genuine root result, only
        // revocation is observable. Final assertions require actual child teardown.
        if (this.complete) { if (!entry.ready) throw denied(); entry.proof.assertCurrent(); }
      }
    } catch { this.fail(); throw denied(); }
  };
  private async observe<T>(attach: (observer: Observer<T>) => Promise<Observation<T> | undefined>,
    accept: (value: T, initial: boolean) => void, retire?: () => void) {
    let adopting = true, retired = false;
    const early: { value: T; retired: boolean }[] = [];
    const advance = (value: T, ending: boolean) => {
      if (retired) throw denied();
      accept(value, false);
      if (ending) { if (!retire) throw denied(); retire(); retired = true; }
    };
    const observation = await attach({ advance: call => {
      if (call.kind !== "value") { this.fail(); return; }
      try {
        if (adopting) { if (early.length >= 32) throw denied(); early.push({ value: call.value, retired: !!call.retired }); }
        else advance(call.value, !!call.retired);
      } catch { this.fail(); }
    }, end: end => {
      // Native task docs retire and end on ordinary terminal settlement. Preserve
      // only their already-observed exact result, never reopen the doc. A nested
      // tool-level error can be handled by QuickJS; native failure is checked separately.
      if (adopting || !retired || end.kind !== "ended") this.fail();
    } });
    if (!observation) throw denied();
    this.observers++; this.add(() => { this.observers--; observation.detach(); });
    accept(observation.value, true); adopting = false;
    for (const call of early) advance(call.value, call.retired);
    early.length = 0; this.alive();
  }

  /** Invoked once from real boundary/permission proof, BEFORE private acquisition.
   * Active entry is reserved synchronously; failed attachment poisons the check.
   */
  async capture(api: Pick<HookApi, "taskId" | "conversationId" | "models">, ctx: context.Context) {
    this.alive();
    this.owner.assertTask(api.taskId, api.models);
    if (this.entries.has(api.taskId)) return;
    if (this.active.size >= this.limit) { this.fail(); throw denied(); }
    const id = api.taskId, conversation = api.conversationId, root = this.root();
    if (!root) { this.fail(); throw denied(); }
    // Authenticate actual Models, not the service root or a reconstructed execution API.
    const proof = this.owner.openPublicationSources(id, api.models);
    const entry: Entry = { proof, edges: [], conversation, ready: false };
    this.entries.set(id, entry); this.active.add(id);
    proof.signal.addEventListener("abort", this.fail, { once: true });
    this.add(() => { proof.signal.removeEventListener("abort", this.fail); proof.dispose(); this.active.delete(id); });
    try {
      const seen = new Set<TaskId>(); let cursor = id;
      for (let depth = 0; depth < 64; depth++) {
        if (seen.has(cursor)) throw denied(); seen.add(cursor);
        const node = await this.engine.getTask(cursor, ctx), input = node?.input;
        if (!node || node.kind !== ToolTask.definition.name || node.conversationId !== conversation || node.owner === undefined ||
            node.abortRequested || node.state.status === "terminal" || node.state.status === "completing" ||
            !input || typeof input !== "object" || Array.isArray(input) || input.kind !== "nested" ||
            input.parent !== node.owner || typeof input.key !== "string" || !input.key) throw denied();
        entry.edges.push({ id: node.id, parent: node.owner, key: input.key });
        if (cursor === root) break; cursor = node.owner;
      }
      if (entry.edges.at(-1)?.id !== root) throw denied();
      // No terminal nodes are in TaskGraph. Absence after original attachment is
      // provisional retirement, NOT success; final supplied-Tx checks prove terminal
      // completed outcomes and actual native result docs. A return is forbidden ABA.
      const retired = new Set<TaskId>();
      await this.observe<TaskGraph>(observer => this.engine.observeTaskGraph(observer, bg), (graph, initial) => {
        for (const edge of entry.edges) {
          const node = graph.tasks[String(edge.id)];
          if (!node) { if (initial) throw denied(); retired.add(edge.id); continue; }
          if (retired.has(edge.id) || node.owner !== edge.parent || node.kind !== ToolTask.definition.name ||
              node.conversationId !== conversation || node.abortRequested || node.blocked ||
              (node.state.status === "completing" && node.state.outcome !== "completed")) throw denied();
        }
      });
      for (const edge of entry.edges) {
        await this.observe<Readonly<ReturnType<typeof NestedCallDoc.definition.initial>>>(
          observer => this.engine.observeDoc(NestedCallDoc, edge.parent, edge.key, observer, bg), value => {
            if (value.taskId !== edge.id) throw denied();
            if (value.result) {
              // Root machine failure is never a successful check. Nested isError
              // is data: native codemode may resolve a schema value or reject a
              // promise which the script handles. Never infer authority from it.
              if (value.result.taskId !== edge.id || (edge.id === root && value.result.isError)) throw denied();
              const next = canonical(value.result);
              if (edge.result !== undefined && next !== edge.result) throw denied(); edge.result = next;
            } else if (edge.result !== undefined) throw denied();
          }, () => { if (edge.result === undefined) throw denied(); edge.retired = true; });
      }
      this.owner.assertTask(id, api.models); this.assertCurrent(); entry.ready = true;
    } catch { this.owner.revokeTask(id); this.fail(); throw denied(); }
  }

  /** Only after bridge.result has awaited the genuine root terminal result. Native
   * ToolTask holds that result until sandbox exit and owned calls have drained.
   */
  completed() { this.alive(); this.complete = true; this.assertCurrent(); }
  async assertTx(tx: Tx) {
    this.assertCurrent();
    if (!this.complete) return; // Admission uses the SAME original check lease too.
    if (!this.entries.size) throw denied();
    try {
      for (const entry of this.entries.values()) {
        await entry.proof.assertFresh(); this.assertCurrent(); // Vault queue only, NEVER Harness reentry.
        for (const edge of entry.edges) {
          const task = await tx.task(edge.id), parent = await tx.task(edge.parent);
          if (!task || task.kind !== ToolTask.definition.name || task.owner !== edge.parent || task.conversationId !== entry.conversation || task.abortRequested ||
              task.state.status !== "terminal" || task.state.outcome.status !== "completed" || edge.result === undefined) throw denied();
          if (edge.retired) {
            if (!edge.normalRetirement || !parent || parent.abortRequested || parent.state.status !== "terminal" || parent.state.outcome.status !== "completed") throw denied();
          } else {
            if (!parent || parent.state.status === "terminal") throw denied();
            const doc = await tx.doc(NestedCallDoc, edge.parent, edge.key, null), result = doc.result;
            if (doc.taskId !== edge.id || !result || result.taskId !== edge.id ||
                (edge.id === this.root() && result.isError) || canonical(result) !== edge.result) throw denied();
          }
        }
      }
      this.assertCurrent(); tx.addBeforeCommit(this.assertCurrent);
    } catch { this.fail(); throw denied(); }
  }
  dispose() {
    if (this.closed) return; this.closed = true;
    for (const close of this.closes.splice(0)) { try { close(); } catch { /* Release every original observer/source. */ } }
    this.entries.clear();
  }
}
