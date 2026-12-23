import { lstatSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import type { PromiRuntime } from "@promi/runtime";
import {
  AgentDoc, configure, context, defineDoc, defineExtension, defineTask, defineTool, LiveDoc, schema as s,
  type ConversationId, type Extension, type Harness, type HostModelOperation, type AgentChange, type ModelRef,
  type SubmissionId, type TaskId, type ToolExecutionApi, type ToolRegistration,
} from "@promi/runtime/native";
import { getSupportedThinkingLevels, MODEL_THINKING_LEVELS as thinkingOrder } from "@promi/runtime/models";
import type { ProductConfigStore } from "../../config/store.js";
import type { SubagentType } from "../../config/entries/subagents.js";
import type { SessionStore } from "../../chats/session-store.js";
import { evaluatePolicies, type ToolPolicyStore } from "../../security/tool-policies.js";
import { toolPolicyAliases } from "../../security/tool-policy-aliases.js";
import type { TrustedDirectories, TrustedDirectoryPolicy } from "../../filesystem/trusted-directories.js";
import type { NativeRootCallAuthority } from "../product-tools/root-call-authority.js";
import type { NativePrivateAuthority, NativeModelSelection, RetainedSourceGuard } from "../../vault/private-authority.js";
import type { TemporaryToolChildGrant, TemporaryToolsHost } from "../temporary-tools/host.js";

/**
 * Subagents: a child conversation owned by a background task of the calling chat.
 *
 * A child uses the same tool registrations as a chat. What it can reach is one piece of data, its
 * grant, written on the child when it starts: tools, folders, model and the parent chat. Every
 * file access checks that grant AND the parent chat's current folder access and security
 * policies, so narrowing the parent narrows its children at once. pi-durable only enables the
 * tools named in the child's agent, and `bash`, dialogs, product tools and child agents are never
 * granted.
 */
const bg = context.BACKGROUND_CONTEXT;
type ThinkingLevel = NonNullable<AgentChange["thinkingLevel"]>;
export const SUBAGENTS_TOOL = "subagents";
const MAX_RECORDS = 200;

type Access = "read" | "read-write";
type Root = { path: string; access: Access };
type TemporaryGrant = { name: string; hash: string; config: string };
export type SubagentGrant = {
  parent: ConversationId; parentChatId: string; id: string; agent: string;
  cwd: string; roots: Root[]; tools: string[]; model: ModelRef; temporary: TemporaryGrant[];
};
/** What a finished subagent needs to continue in a fresh run: the same grant, effort and instructions. */
type Launch = { grant: SubagentGrant; thinkingLevel: ThinkingLevel; instructions: string; exclusive: boolean };
export type SubagentRecord = {
  id: string; agent: string; task: string; description?: string; cwd: string; startedAt: number;
  child: ConversationId; anchor: TaskId<null>; submission?: SubmissionId;
  /** The text the current run submits: the task, or the message that continued it. */
  input: string;
  /** Tool calls that started or last continued it, so a replayed call does not repeat. */
  startedBy: TaskId; continuedBy?: TaskId;
  launch: Launch;
};
/** This chat's subagents, newest last. Finished ones stay readable until trimmed. */
export const SubagentChildren = defineDoc<{ items: SubagentRecord[] }>({
  kind: "promi.subagent-children", version: 1, scope: "conversation", history: "latest", fork: "initial",
  initial: () => ({ items: [] }), checkpointWhen: () => true,
});
/** Written once on the child when it starts; a continued run's fork gets a copy. */
const SubagentGrantDoc = defineDoc<{ grant: SubagentGrant | null }>({
  kind: "promi.subagent-grant", version: 1, scope: "conversation", history: "latest", fork: "initial",
  initial: () => ({ grant: null }), checkpointWhen: () => true,
});
/** Working folders held by running exclusive subagents, across every chat. */
const WorkspaceClaims = defineDoc<{ items: { cwd: string; anchor: TaskId<null> }[] }>({
  kind: "promi.subagent-claims", version: 1, scope: "session", initial: () => ({ items: [] }), checkpointWhen: () => true,
});

export async function readSubagentRecord(reader: Pick<Harness, "snapshot">, parent: ConversationId, id: string, ctx = bg) {
  return (await reader.snapshot(SubagentChildren, parent, ctx))?.items.find(item => item.id === id);
}

const denied = () => new Error("This subagent can no longer use that; its chat or grant changed");
function contains(root: string, path: string) { const part = relative(root, path); return !isAbsolute(part) && part !== ".." && !part.startsWith(`..${sep}`); }
function directory(path: string) { const canonical = realpathSync(path); if (!statSync(canonical).isDirectory()) throw new Error(`${path} is not a folder`); return canonical; }
/** A write never goes through a symbolic link or replaces a root itself. */
function assertWritePath(root: string, path: string) {
  if (!contains(root, path) || path === root) throw new Error("Writes must stay inside the subagent's folders");
  let current = root;
  const parts = relative(root, path).split(sep);
  for (let index = 0; index < parts.length; index++) {
    current = join(current, parts[index]!);
    try {
      const stat = lstatSync(current);
      if (stat.isSymbolicLink() || (index < parts.length - 1 ? !stat.isDirectory() : !stat.isFile())) throw new Error("Subagents cannot write through links");
    } catch (error) { if (error instanceof Error && "code" in error && error.code === "ENOENT") continue; throw error; }
  }
}
function rejectSymlinks(path: string) {
  for (let ancestor = path; ; ancestor = dirname(ancestor)) {
    try { if (lstatSync(ancestor).isSymbolicLink()) throw new Error("A subagent workspace cannot go through a link"); }
    catch (error) { if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error; }
    if (dirname(ancestor) === ancestor) return;
  }
}
const json = z.record(z.string(), z.json());
const id = s.str({ minLength: 1, maxLength: 100 });

export const subagentsParameters = s.union([
  s.obj({
    kind: s.lit("start"),
    agent: s.str({ minLength: 1, maxLength: 40, description: "Type name from list" }),
    task: s.str({ minLength: 1, description: "Complete, self-contained instructions; the subagent sees nothing else from this chat" }),
    description: s.opt(s.str({ maxLength: 200, description: "Short label shown to the user" })),
    workspace: s.opt(s.str({ minLength: 1, description: "Folder it works in, created if missing for writable types. Default: this chat's folder, when the type allows" })),
    folders: s.opt(s.arr(s.obj({ path: s.str({ minLength: 1 }), access: s.oneOf(["read", "read-write"]) }), { maxItems: 32, description: "Extra folders, within this chat's access" })),
    model: s.opt(s.str({ minLength: 1, description: "provider/model instead of the type's" })),
    temporary_tools: s.opt(s.arr(s.obj({ name: s.str(), config: s.opt(s.map(s.unknown())) }), { maxItems: 32, description: "Share this chat's temporary tool servers; read promi://temporary-tools.md first" })),
  }),
  s.obj({ kind: s.lit("list") }),
  s.obj({ kind: s.lit("result"), id }),
  s.obj({ kind: s.lit("message"), id, message: s.str({ minLength: 1 }), queue: s.opt(s.bool({ description: "Deliver after its current step instead of now" })) }),
  s.obj({ kind: s.lit("stop"), id }),
]);

/** The background task that owns a child conversation: submit its task, then wait for it to settle. */
function createRunTask(engine: () => Harness) {
return defineTask<null, { phase: "submit" } | { phase: "wait"; submission: SubmissionId }, null>({
    name: "promi.subagent-run", version: 1, initial: () => ({ phase: "submit" }),
    phases: {
      submit: async (task, runtime, ctx) => {
        const item = (await runtime.snapshot(SubagentChildren, runtime.conversationId, ctx))?.items.find(entry => entry.anchor === task.id);
        if (!item) throw new Error("Missing subagent record");
        const child = await runtime.conversation(item.child, ctx);
        if (!child) throw new Error("Missing subagent conversation");
        await runtime.commit(async tx => {
          const submission = await child.submit(tx, { type: "input", content: item.input, requestId: `subagent:${task.id}` });
          const record = (await tx.doc(SubagentChildren, runtime.conversationId)).items.find(entry => entry.anchor === task.id);
          if (record) record.submission = submission;
          return { status: "running", checkpoint: { phase: "wait", submission } };
        }, ctx);
      },
      wait: async (task, runtime, ctx) => {
        const submission = await engine().submission(task.state.checkpoint.submission, ctx);
        if (!submission) throw new Error("Missing subagent submission");
        const settlement = await submission.wait(ctx);
        const item = (await runtime.snapshot(SubagentChildren, runtime.conversationId, ctx))?.items.find(entry => entry.anchor === task.id);
        if (item) await (await runtime.conversation(item.child, ctx))?.waitForIdle(ctx);
        const failure = settlement.status === "done" ? undefined
          : item && (await runtime.snapshot(LiveDoc, item.child, ctx))?.runFailure;
        await runtime.commit(async tx => {
          const claims = await tx.doc(WorkspaceClaims); claims.items = claims.items.filter(claim => claim.anchor !== task.id);
          if (settlement.status === "done") return { status: "terminal", outcome: { status: "completed", result: null } };
          const reason = failure?.reason ?? settlement.reason, detail = failure?.detail;
          return { status: "terminal", outcome: { status: "failed", error: {
            message: `The subagent stopped without an answer (${reason})${detail ? `: ${detail.slice(0, 1_000)}` : ""}`,
            detail: { reason },
          } } };
        }, ctx);
      },
    },
    abort: async (task, runtime, ctx) => runtime.commit(async tx => {
      const claims = await tx.doc(WorkspaceClaims); claims.items = claims.items.filter(claim => claim.anchor !== task.id);
      return { status: "terminal", outcome: { status: "aborted" } };
    }, ctx),
  });
}
type RunTask = ReturnType<typeof createRunTask>;

export interface NativeSubagentsOptions {
  runtime: PromiRuntime;
  roots: NativeRootCallAuthority;
  privateAuthority: NativePrivateAuthority;
  store: SessionStore;
  policies: ToolPolicyStore;
  config: ProductConfigStore;
  trustedDirectories: TrustedDirectories;
  cwd(chatId: string): string;
  /** Whether Settings → Models allows a model; absent means every registered model. */
  modelAllowed?(provider: string, modelId: string): boolean;
  temporaryTools?: TemporaryToolsHost;
  /** The application admission gate: no new subagents while the core drains for restart. */
  assertAdmission?(): void;
}

export class NativeSubagents {
  readonly extension: Extension;
  /** Child-only tools; installed so a child's agent can name them, never offered to chats. */
  readonly childExtensions: readonly Extension[];
  private permissions?: Extension;
  private readonly run: RunTask;
  private readonly recordedTemporary = new Map<string, () => void>();
  private closed = false;

  constructor(private readonly o: NativeSubagentsOptions, childExtensions: { files: Extension; temporary?: Extension }) {
    this.childExtensions = [childExtensions.files, ...(childExtensions.temporary ? [childExtensions.temporary] : [])];
    const Run = this.run = createRunTask(() => this.engine());
    const tool = defineTool({
      name: SUBAGENTS_TOOL,
      description: "Delegate bounded work to background subagents. start runs a type from list with a self-contained task (it never sees this chat) and returns its id. Finished subagents do not wake this chat: block with wait (kind subagents) or read result later; threads read/search with its id shows its full history. message steers a running one, or continues a finished one with its history; stop cancels one. A subagent can only reach folders this chat can, and only what its type allows.",
      replay: "safe", parameters: subagentsParameters,
      execute: async (args, api, ctx) => {
        await this.authorize(api, ctx);
        const output = (value: unknown) => ({ output: [{ type: "text" as const, text: JSON.stringify(value) }] });
        switch (args.kind) {
          case "list": return output(await this.list(api, ctx));
          case "result": return output(await this.result(api.conversationId, args.id, ctx));
          case "message": return output(await this.message(api, args.id, args.message, args.queue === true, ctx));
          case "stop": {
            const item = await this.find(api.conversationId, args.id, ctx);
            await this.engine().abortTask(item.anchor, ctx); await this.engine().waitForTask(item.anchor, ctx);
            return output({ id: args.id, stopped: true });
          }
          case "start": {
            const record = await this.start(api, args, ctx);
            return output({ id: record.id, agent: record.agent, workspace: record.cwd, status: "running" });
          }
        }
      },
    });
    this.extension = defineExtension({ name: "promi.subagents", tasks: [Run], tools: [tool] });
  }

  private engine(): Harness { if (this.closed) throw new Error("Subagents are shutting down"); return this.o.runtime.engine; }

  /** runtime.bindLifecycle(): pins the mandatory permissions guard that every child carries. */
  bind(_engine: Harness, guard: Extension) {
    if (guard.name !== "promi.permissions") throw new Error("Mandatory permissions extension missing");
    this.permissions = guard;
  }

  /** Only an interactive, attended chat may manage subagents. */
  private async authorize(api: ToolExecutionApi, ctx: Parameters<NativeRootCallAuthority["proveRoot"]>[3]) {
    const root = await this.o.roots.proveRoot(api.taskId, api.conversationId, api.models, ctx);
    if (!root.principal.interactive || root.principal.unattended || root.principal.automation) throw new Error("Subagents can only be managed from an interactive chat");
    return root.principal.chatId;
  }

  private types(): readonly SubagentType[] { return this.o.config.subagentTypes().filter(type => type.enabled); }

  private async find(parent: ConversationId, id: string, ctx = bg) {
    const item = await readSubagentRecord(this.engine(), parent, id, ctx);
    if (!item) throw new Error(`No subagent ${id} in this chat; see subagents list`);
    return item;
  }

  private async status(item: SubagentRecord, ctx = bg) {
    const task = await this.engine().getTask(item.anchor, ctx);
    return !task ? "missing" : task.state.status === "terminal" ? task.state.outcome.status : "running";
  }

  private async list(api: ToolExecutionApi, ctx: typeof bg) {
    const items = (await this.engine().snapshot(SubagentChildren, api.conversationId, ctx))?.items ?? [];
    return {
      types: this.types().map(type => ({
        name: type.name, description: type.description, model: type.model, thinking: type.thinking,
        tools: type.tools, folders: type.folders, workspace: type.workspace,
      })),
      subagents: await Promise.all(items.slice(-50).map(async item => ({
        id: item.id, agent: item.agent, ...(item.description ? { description: item.description } : {}),
        workspace: item.cwd, startedAt: item.startedAt, status: await this.status(item, ctx),
      }))),
    };
  }

  private async result(parent: ConversationId, id: string, ctx: typeof bg) {
    const item = await this.find(parent, id, ctx), engine = this.engine();
    const task = await engine.getTask(item.anchor, ctx);
    const status = !task ? "missing" : task.state.status === "terminal" ? task.state.outcome.status : "running";
    const error = task?.state.status === "terminal" && task.state.outcome.status === "failed" ? task.state.outcome.error.message : undefined;
    let answer = "";
    if (item.submission) {
      const submission = await engine.submission(item.submission, ctx);
      const state = await submission?.status(ctx);
      if (state?.status === "done" && state.answer !== undefined) {
        const entry = await engine.commit(tx => tx.entry(state.answer!), ctx);
        answer = entry?.model?.flatMap(message => message.role === "assistant" ? message.content.filter(block => block.type === "text").map(block => block.text) : []).join("\n") ?? "";
      }
    }
    return { id, status, answer, ...(error ? { error } : {}) };
  }

  /** For threads read/search: a subagent of this chat, by name, with its tool calls and results. */
  async threadMessages(parent: ConversationId, id: string, ctx = bg) {
    const item = await this.find(parent, id, ctx);
    const found = await this.engine().conversation(item.child, ctx);
    if (!found) throw new Error(`Subagent ${id} has no history`);
    const child = found;
    const clip = (text: string, max: number) => text.length > max ? `${text.slice(0, max)}… (${text.length - max} more characters)` : text;
    async function* messages() {
      let cursor: Parameters<typeof child.entries>[2];
      do {
        const page = await child.entries({ order: "descending" }, 200, cursor, ctx);
        for (const entry of page.items) {
          const list = [...(entry.model ?? []).entries()].reverse();
          for (const [index, m] of list) {
            const at = { id: `${id}:${entry.id}-${index}`, timestamp: m.timestamp };
            if (m.role === "user") {
              const text = typeof m.content === "string" ? m.content : m.content.filter(b => b.type === "text").map(b => b.text).join("\n");
              if (text) yield { ...at, role: "user" as const, text };
            } else if (m.role === "assistant") {
              for (const block of [...m.content].reverse()) {
                if (block.type === "toolCall") yield { ...at, role: "tool_call" as const, text: clip(`${block.name}(${JSON.stringify(block.arguments)})`, 1000) };
              }
              const text = m.content.filter(b => b.type === "text").map(b => b.text).join("\n");
              if (text) yield { ...at, role: "assistant" as const, text };
            } else if (m.role === "toolResult") {
              const text = m.content.filter(b => b.type === "text").map(b => b.text).join("\n");
              yield { ...at, role: "tool_result" as const, text: clip(`${m.isError ? "error from " : ""}${m.toolName}: ${text}`, 4000) };
            }
          }
        }
        cursor = page.next;
      } while (cursor);
    }
    return { subagent: id, agent: item.agent, status: await this.status(item, ctx), messages: messages() };
  }

  /** A running subagent is steered (or gets a follow-up); a finished one continues with its history in a new run. */
  private async message(api: ToolExecutionApi, id: string, message: string, queue: boolean, ctx: typeof bg) {
    await this.authorize(api, ctx);
    const parent = api.conversationId, engine = this.engine();
    const item = await this.find(parent, id, ctx);
    if (item.continuedBy === api.taskId) return { id, status: "running", continued: true };
    if (await this.status(item, ctx) === "running") {
      const child = await engine.conversation(item.child, ctx);
      if (!child) throw new Error("Missing subagent conversation");
      await engine.commit(tx => child.submit(tx, { type: "input", content: message, requestId: `subagent-message:${api.taskId}`, whenBusy: queue ? "followUp" : "steer", whenIdle: "reject" }), ctx);
      return { id, status: "running", delivered: queue ? "queued" : "now" };
    }
    this.o.assertAdmission?.();
    const { grant, thinkingLevel, instructions, exclusive } = item.launch;
    const { extensions, tools } = this.childTools(grant.tools);
    const permissions = this.permissions; if (!permissions) throw new Error("Subagents are not ready yet");
    await engine.commit(async tx => {
      const list = await tx.doc(SubagentChildren, parent);
      const record = list.items.find(entry => entry.id === id); if (!record) throw new Error(`No subagent ${id} in this chat`);
      if (record.continuedBy === api.taskId) return;
      if ((await tx.task(record.anchor))?.state.status !== "terminal") throw new Error(`${id} is running again; message it once more to steer it`);
      const at = await tx.latestEntryId(record.child);
      if (at === undefined) throw new Error(`${id} has no history to continue`);
      const anchor = await tx.createTask(this.run, null, { conversationId: parent, ownership: { kind: "conversation" }, background: true });
      if (exclusive) await this.claim(tx, grant.cwd, anchor);
      const child = await tx.forkConversation(record.child, at, { ownership: { kind: "task", taskId: anchor } });
      await configure(tx, child.id, { model: grant.model, thinkingLevel, instructions, cwd: grant.cwd, extensions: [...extensions, permissions], tools, modelTools: tools });
      (await tx.doc(SubagentGrantDoc, child.id)).grant = { ...grant, parent };
      record.child = child.id; record.anchor = anchor; record.input = message; record.continuedBy = api.taskId;
      delete record.submission;
    }, ctx);
    return { id, status: "running", continued: true };
  }

  /** One running exclusive subagent per working folder, across every chat. */
  private async claim(tx: Parameters<Parameters<Harness["commit"]>[0]>[0], cwd: string, anchor: TaskId<null>) {
    const claims = await tx.doc(WorkspaceClaims), live: { cwd: string; anchor: TaskId<null> }[] = [];
    for (const claim of claims.items) if ((await tx.task(claim.anchor))?.state.status !== "terminal") live.push(claim);
    if (live.some(claim => contains(claim.cwd, cwd) || contains(cwd, claim.cwd))) throw new Error(`Another running subagent is already working in ${cwd}`);
    claims.items = [...live, { cwd, anchor }];
  }

  private async start(api: ToolExecutionApi, args: StartArgs, ctx: typeof bg) {
    this.o.assertAdmission?.();
    const chatId = await this.authorize(api, ctx), parent = api.conversationId, engine = this.engine();
    const type = this.types().find(candidate => candidate.name === args.agent);
    if (!type) throw new Error(`No subagent type ${args.agent}; available: ${this.types().map(t => t.name).join(", ") || "none"}`);
    const replayed = (await engine.snapshot(SubagentChildren, parent, ctx))?.items.find(item => item.startedBy === api.taskId);
    if (replayed) return replayed;
    const row = this.o.store.get(chatId); if (!row) throw new Error("Unknown chat");
    const parentCwd = this.o.cwd(chatId);
    const policy = this.o.trustedDirectories.policy(chatId, () => this.o.store.get(chatId)?.trustedDirectories ?? [], parentCwd);
    const parentAgent = await engine.snapshot(AgentDoc, parent, ctx);
    const roots = this.folders(type, args, policy, parentCwd);
    const cwd = roots[0]!.path;

    // Model and effort: the type's defaults, the call's allowed overrides, or the calling chat's.
    const allowed = (provider: string, modelId: string) => this.o.modelAllowed?.(provider, modelId) ?? true;
    const requested = args.model ?? (type.model === "inherit" ? undefined : type.model);
    let model: ModelRef | undefined = parentAgent?.model;
    if (requested) {
      const available = api.models.getModels().filter(candidate => allowed(candidate.provider, candidate.id));
      const exact = available.filter(candidate => `${candidate.provider}/${candidate.id}` === requested);
      const matches = exact.length ? exact : available.filter(candidate => `${candidate.provider}/${candidate.id} ${candidate.name}`.toLowerCase().includes(requested.toLowerCase()));
      if (matches.length !== 1) throw new Error(`Model ${requested} is unknown, disabled or ambiguous`);
      model = { provider: matches[0]!.provider, modelId: matches[0]!.id };
    }
    if (!model || !allowed(model.provider, model.modelId)) throw new Error("No usable model for this subagent");
    const actual = api.models.getModel(model.provider, model.modelId);
    if (!actual) throw new Error(`Model ${model.provider}/${model.modelId} is not available`);
    // The type's effort, or the nearest lower one this model supports.
    const supported = getSupportedThinkingLevels(actual);
    const wanted: ThinkingLevel = type.thinking === "inherit" ? parentAgent?.thinkingLevel ?? "off" : type.thinking;
    const thinkingLevel = thinkingOrder.slice(0, thinkingOrder.indexOf(wanted) + 1).reverse().find(level => supported.includes(level)) ?? "off";

    const temporary = await this.temporaryGrants(chatId, args.temporary_tools ?? []);
    const toolNames: string[] = [...type.tools, ...(temporary.length ? ["temporary_tools"] : [])];
    const { extensions, tools } = this.childTools(toolNames);

    const instructions = `${type.instructions}\n\n<promi_subagent_access>\nWorking folder: ${cwd}\n${roots.map(root => `${root.path} (${root.access})`).join("\n")}\nEverything outside these folders is unavailable. You cannot run commands, ask the user anything, or start other agents.\n</promi_subagent_access>`;
    const permissions = this.permissions; if (!permissions) throw new Error("Subagents are not ready yet");

    return engine.commit(async tx => {
      const list = await tx.doc(SubagentChildren, parent);
      const prior = list.items.find(item => item.startedBy === api.taskId); if (prior) return { ...prior };
      // Readable names: scout-1, scout-2, … per chat.
      const used = new Set(list.items.map(item => item.id));
      let n = list.items.filter(item => item.agent === type.name).length + 1;
      while (used.has(`${type.name}-${n}`)) n++;
      const id = `${type.name}-${n}`;
      const anchor = await tx.createTask(this.run, null, { conversationId: parent, ownership: { kind: "conversation" }, background: true });
      if (type.exclusiveWorkspace) await this.claim(tx, cwd, anchor);
      const child = await tx.createConversation({ ownership: { kind: "task", taskId: anchor } });
      await configure(tx, child.id, { model, thinkingLevel, instructions, cwd, extensions: [...extensions, permissions], tools, modelTools: tools });
      const grant: SubagentGrant = { parent, parentChatId: chatId, id, agent: type.name, cwd, roots, tools: toolNames, model, temporary };
      (await tx.doc(SubagentGrantDoc, child.id)).grant = grant;
      const created: SubagentRecord = {
        id, agent: type.name, task: args.task, ...(args.description ? { description: args.description } : {}), cwd, startedAt: Date.now(),
        child: child.id, anchor, input: args.task, startedBy: api.taskId, launch: { grant, thinkingLevel, instructions, exclusive: type.exclusiveWorkspace },
      };
      list.items.push(created);
      if (list.items.length > MAX_RECORDS) {
        const keep: SubagentRecord[] = [];
        for (const [index, item] of list.items.entries()) {
          if (index >= list.items.length - MAX_RECORDS || (await tx.task(item.anchor))?.state.status !== "terminal") keep.push(item);
        }
        list.items = keep;
      }
      return { ...created };
    }, ctx);
  }

  /** The working folder first, then extra folders; each within the parent chat's live access and the type's cap. */
  private folders(type: SubagentType, args: StartArgs, policy: TrustedDirectoryPolicy, parentCwd: string): Root[] {
    const roots = new Map<string, Access>();
    const expand = (path: string) => resolve(parentCwd, policy.expandPath(path));
    if (args.workspace !== undefined) {
      const target = expand(args.workspace);
      if (type.folders === "read-write") {
        rejectSymlinks(target);
        const writable = policy.resolveWritablePath(target);
        mkdirSync(writable, { recursive: true, mode: 0o700 });
        roots.set(directory(policy.resolveTrustedPath(writable, "write")), "read-write");
      } else roots.set(directory(policy.resolveTrustedPath(target, "read")), "read");
    } else {
      if (type.workspace === "required") throw new Error(`The ${type.name} type needs workspace: the folder it works in`);
      const own = directory(policy.resolveTrustedPath(parentCwd, type.folders === "read-write" ? "write" : "read"));
      roots.set(own, type.folders);
      // A read-only type without a workspace may read everything its chat can.
      if (type.folders === "read") for (const path of policy.readRoots()) {
        try { const canonical = directory(policy.resolveTrustedPath(path, "read")); if (!roots.has(canonical)) roots.set(canonical, "read"); }
        catch (error) { if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error; }
      }
    }
    for (const extra of args.folders ?? []) {
      if (extra.access === "read-write" && type.folders !== "read-write") throw new Error(`The ${type.name} type can only read folders`);
      const path = directory(policy.resolveTrustedPath(expand(extra.path), extra.access === "read-write" ? "write" : "read"));
      if (roots.get(path) !== "read-write") roots.set(path, extra.access);
    }
    return [...roots].map(([path, access]) => ({ path, access }));
  }

  private childTools(names: readonly string[]) {
    const registry = this.o.runtime.pluginBindings().registry.snapshot();
    const filesystem = registry.extension("promi.filesystem");
    if (!filesystem) throw new Error("File tools are unavailable");
    const candidates = [filesystem, ...this.childExtensions];
    const extensions: Extension[] = [], tools: ToolRegistration[] = [];
    for (const name of names) {
      if (/^(?:bash|codemode|subagents)$/u.test(name)) throw new Error(`Subagents cannot use ${name}`);
      const owners = candidates.filter(extension => extension.tools?.some(tool => tool.name === name));
      if (owners.length !== 1) throw new Error(`Subagent tool ${name} is unavailable`);
      const owner = owners[0]!;
      tools.push(owner.tools!.find(tool => tool.name === name)!);
      if (!extensions.includes(owner)) extensions.push(owner);
    }
    return { extensions, tools };
  }

  private async temporaryGrants(chatId: string, requested: readonly { name: string; config?: { [key: string]: unknown } }[]): Promise<TemporaryGrant[]> {
    if (!requested.length) return [];
    const host = this.o.temporaryTools; if (!host) throw new Error("Temporary tools are unavailable");
    if (new Set(requested.map(tool => tool.name)).size !== requested.length) throw new Error("Each temporary tool can be shared once");
    const grants: TemporaryGrant[] = [];
    for (const spec of requested) {
      const config = json.parse(spec.config ?? {});
      const before = await host.ensureRunning(chatId, spec.name);
      if (before.changedSinceStart) throw new Error(`Temporary server ${spec.name} changed; restart it first`);
      await host.validateChildConfig(chatId, { name: spec.name, config }, undefined, { expectedHash: before.hash });
      const after = host.list(chatId, [spec.name]);
      if (after.length !== 1 || after[0]!.status !== "running" || after[0]!.hash !== before.hash) throw new Error(`Temporary server ${spec.name} changed while starting`);
      grants.push({ name: spec.name, hash: before.hash, config: JSON.stringify(config) });
    }
    return grants;
  }

  // ---- Child-side checks: every call, against the grant and the parent's live state. ----

  private async grantOf(conversationId: ConversationId): Promise<SubagentGrant> {
    const engine = this.engine();
    const conversation = await engine.commit(tx => tx.conversation(conversationId), bg);
    const grant = (await engine.snapshot(SubagentGrantDoc, conversationId, bg))?.grant;
    if (!conversation?.owner?.taskId || !grant || conversation.owner.conversationId !== grant.parent) throw denied();
    const anchor = await engine.getTask(conversation.owner.taskId, bg);
    if (!anchor || anchor.abortRequested || anchor.state.status === "terminal") throw denied();
    const row = this.o.store.get(grant.parentChatId);
    if (!row || row.archived || this.o.store.projectForChat(grant.parentChatId)?.project.archived) throw denied();
    return grant;
  }

  /** The calling task belongs to a live subagent; returns its grant. */
  async proveChild(taskId: TaskId, conversationId: ConversationId, models?: HostModelOperation["models"]) {
    const signal = this.o.privateAuthority.assertTask(taskId, models);
    const task = await this.engine().getTask(taskId, bg);
    if (!task || task.conversationId !== conversationId) throw denied();
    const grant = await this.grantOf(conversationId);
    const guard: RetainedSourceGuard = {
      signal,
      assertCurrent: () => { this.o.privateAuthority.assertTask(taskId); signal.throwIfAborted(); },
      assertFresh: async () => { this.o.privateAuthority.assertTask(taskId); await this.grantOf(conversationId); },
    };
    return { role: "subagent" as const, parentPublicId: grant.parentChatId, tools: grant.tools, model: grant.model, grant, guard };
  }

  /** Model calls of a chat go to its root rules; a child may only generate with its granted model. */
  async assertModelUse(taskId: TaskId, selection?: NativeModelSelection) {
    this.o.privateAuthority.assertTask(taskId);
    const task = await this.engine().getTask(taskId, bg); if (!task) throw denied();
    const conversation = await this.engine().commit(tx => tx.conversation(task.conversationId), bg);
    if (!conversation?.owner) return this.o.roots.assertModelUse(taskId);
    const proof = await this.proveChild(taskId, task.conversationId);
    if (task.kind !== "pi.generation" || !selection || selection.conversationId !== task.conversationId || selection.purpose !== "generation"
      || selection.model?.provider !== proof.model.provider || selection.model?.modelId !== proof.model.modelId) {
      this.o.privateAuthority.revokeTask(taskId); throw denied();
    }
    await proof.guard.assertFresh();
  }

  /** The child's folders for its execution environment. Paths reaching it were checked by resolveFile. */
  async filesystemScope(conversationId: ConversationId) {
    const grant = await this.grantOf(conversationId);
    return { root: grant.cwd, writable: grant.roots.some(root => root.path === grant.cwd && root.access === "read-write"), roots: grant.roots, assertCurrent: () => { if (this.closed) throw denied(); } };
  }

  async resolveRead(api: Pick<ToolExecutionApi, "taskId" | "conversationId" | "models">, path: string, operation: "read" | "list") { return this.resolveFile(api, { path, operation }); }
  async resolveSearch(api: Pick<ToolExecutionApi, "taskId" | "conversationId" | "models">, path: string, tool: "grep_files" | "find_files") { return this.resolveFile(api, { path, operation: "list", tool }); }
  async resolveSearchRead(api: Pick<ToolExecutionApi, "taskId" | "conversationId" | "models">, path: string) { return this.resolveFile(api, { path, operation: "read", tool: "grep_files" }); }
  async resolveMetadata(api: Pick<ToolExecutionApi, "taskId" | "conversationId" | "models">, path: string) { return this.resolveFile(api, { path, operation: "read", tool: "file_info" }); }

  /** One path for one tool call: inside the grant's folders AND the parent chat's current access and policies. */
  async resolveFile(api: Pick<ToolExecutionApi, "taskId" | "conversationId" | "models">, request: {
    path: string; operation: "read" | "list" | "write" | "edit"; tool?: "grep_files" | "find_files" | "file_info"; requestApproval?: boolean;
    content?: string; edits?: readonly { oldText: string; newText: string }[];
  }) {
    if (request.requestApproval) throw new Error("Subagents cannot ask for one-off file access");
    const { grant, guard } = await this.proveChild(api.taskId, api.conversationId, api.models);
    const tool = request.tool ?? (request.operation === "list" ? "ls" : request.operation);
    const writable = request.operation === "write" || request.operation === "edit";
    if (!grant.tools.includes(tool)) throw new Error(`This subagent cannot use ${tool}`);
    const args = { path: request.path, ...(request.content === undefined ? {} : { content: request.content }), ...(request.edits === undefined ? {} : { edits: request.edits.map(edit => ({ ...edit })) }) };
    const checked = evaluatePolicies(this.o.policies.effectivePolicies(grant.parentChatId), tool, args, [...toolPolicyAliases(tool), ...(request.tool && request.operation === "read" ? ["read"] : [])]);
    if (checked.denies.length || checked.asks.length || checked.judge.length) throw new Error(`Security policies do not let subagents ${tool} ${request.path}`);
    const absolute = isAbsolute(request.path) ? resolve(request.path) : resolve(grant.cwd, request.path);
    const inside = (path: string) => grant.roots.some(root => (!writable || root.access === "read-write") && contains(root.path, path));
    const root = grant.roots.find(candidate => (!writable || candidate.access === "read-write") && contains(candidate.path, absolute));
    if (!root) throw new Error(`${request.path} is outside this subagent's ${writable ? "writable " : ""}folders`);
    if (writable) assertWritePath(root.path, absolute);
    const policy = this.o.trustedDirectories.policy(grant.parentChatId, () => this.o.store.get(grant.parentChatId)?.trustedDirectories ?? [], this.o.cwd(grant.parentChatId));
    const path = request.operation === "write" ? policy.resolveWritablePath(absolute) : policy.resolveTrustedPath(absolute, writable ? "write" : "read");
    const canonical = request.operation === "write" ? path : realpathSync(path);
    if (!inside(canonical)) throw new Error(`${request.path} leads outside this subagent's folders`);
    guard.assertCurrent();
    return canonical;
  }

  /** The temporary servers this child was given, recorded with the registry on first use. */
  async temporaryScope(api: Pick<ToolExecutionApi, "taskId" | "conversationId" | "models">) {
    const { grant, guard } = await this.proveChild(api.taskId, api.conversationId, api.models);
    const host = this.o.temporaryTools;
    if (!host || !grant.temporary.length || !grant.tools.includes("temporary_tools")) throw new Error("This subagent has no temporary tools");
    const parentSession = `native-parent:${grant.parent}`;
    const childGrant: TemporaryToolChildGrant = {
      chatId: grant.parentChatId, agentId: grant.id, agentType: grant.agent, workspace: grant.cwd,
      tools: grant.temporary.map(tool => ({ name: tool.name, config: json.parse(JSON.parse(tool.config)) })),
    };
    const key = `${parentSession}:${grant.id}`;
    if (!host.childGrant(parentSession, grant.id)) this.recordedTemporary.set(key, host.recordChildGrant(parentSession, childGrant));
    const hashes = Object.fromEntries(grant.temporary.map(tool => [tool.name, tool.hash]));
    const beforeStart = () => { guard.assertCurrent(); if (this.o.config.snapshot().value.sandbox.enabled) throw new Error("Cannot restart a temporary server while sandbox protection is enabled"); };
    return { host, grant: childGrant, hashes, beforeStart, sessionId: `native-child:${api.conversationId}`, guard };
  }

  close() {
    if (this.closed) return; this.closed = true;
    for (const release of this.recordedTemporary.values()) { try { release(); } catch { /* already gone */ } }
    this.recordedTemporary.clear();
  }
}

type StartArgs = Extract<s.Static<typeof subagentsParameters>, { kind: "start" }>;
