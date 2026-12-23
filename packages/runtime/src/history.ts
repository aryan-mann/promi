export { IndexedLegacy, MAX_INDEXED_SOURCE_BYTES } from "./history-indexed";
/** One-way, offline-only import. No SessionManager/AgentSession and no scheduler operations. */
import { createHash } from "node:crypto";
import { isAbsolute, resolve } from "node:path";
import { open } from "node:fs/promises";
import { constants, closeSync, fstatSync, openSync, readSync } from "node:fs";
import { TextDecoder } from "node:util";
import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import {
  configure, defineDoc, defineDocFamily, InboxDoc, LiveDoc,
  type ContextEdit, type ConversationId, type Cursor, type EntryId, type Harness, type Tx,
} from "@earendil-works/pi-durable";
import { MODEL_THINKING_LEVELS } from "@earendil-works/pi-ai/providers/model-schema";
import type { Message } from "@earendil-works/pi-ai";
import { z } from "zod";

// Explicit architectural limit: this legacy DATA reader keeps a validated in-memory tree.
// This is not a message-count cap. Refuse BEFORE allocating a larger transcript.
export const MAX_SOURCE_BYTES = 64 * 1024 * 1024;
const CHUNK_BYTES = 48 * 1024;
const json = z.json();
const text = z.object({ type: z.literal("text"), text: z.string(), textSignature: z.string().optional() }).strict();
const image = z.object({ type: z.literal("image"), data: z.string(), mimeType: z.string() }).strict();
const thinking = z.object({ type: z.literal("thinking"), thinking: z.string(), thinkingSignature: z.string().optional(), redacted: z.boolean().optional() }).strict();
const call = z.object({ type: z.literal("toolCall"), id: z.string().min(1), name: z.string().min(1), arguments: z.record(z.string(), json), thoughtSignature: z.string().optional(), namespace: z.string().optional(), argumentsError: z.string().optional() }).strict();
const usage = z.object({ input: z.number().nonnegative(), output: z.number().nonnegative(), cacheRead: z.number().nonnegative(), cacheWrite: z.number().nonnegative(), cacheWrite1h: z.number().nonnegative().optional(), reasoning: z.number().nonnegative().optional(), totalTokens: z.number().nonnegative(), cost: z.object({ input: z.number(), output: z.number(), cacheRead: z.number(), cacheWrite: z.number(), total: z.number(), totalFromProvider: z.boolean().optional() }).strict() }).strict();
const content = z.union([z.string(), z.array(z.union([text, image]))]);
const system = z.object({
  role: z.literal("system"), content: z.union([z.string(), z.array(text)]), timestamp: z.number().finite(),
  sections: z.record(z.string(), z.string().nullable()).optional(),
  toolsAdded: z.array(z.object({ name: z.string(), description: z.string(), parameters: z.record(z.string(), json), constrainedSampling: z.union([
    z.literal(false), z.object({ type: z.literal("json_schema"), strict: z.enum(["prefer", "require"]) }).strict(),
    z.object({ type: z.literal("grammar"), variants: z.object({ openai_lark: z.string().optional(), openai_regex: z.string().optional() }).strict() }).strict(),
  ]).optional() }).strict()).optional(),
  toolsRemoved: z.array(z.object({ name: z.string() }).strict()).optional(),
}).strict();
const diagnostic = z.object({ type: z.string(), timestamp: z.number().finite(), error: z.object({ name: z.string().optional(), message: z.string(), stack: z.string().optional(), code: z.union([z.string(), z.number()]).optional() }).strict().optional(), details: z.record(z.string(), json).optional() }).strict();
const assistantContent = z.array(z.union([text, thinking, call]));
const replacementContent = z.union([z.string(), z.array(z.union([text, image, thinking, call]))]);
const message = z.discriminatedUnion("role", [
  system,
  z.object({ role: z.literal("user"), content, timestamp: z.number().finite() }).strict(),
  z.object({ role: z.literal("assistant"), content: assistantContent, api: z.string().min(1), provider: z.string().min(1), model: z.string().min(1), usage, stopReason: z.enum(["pending", "stop", "length", "toolUse", "error", "aborted", "deferred"]), deferred: z.object({ provider: z.string(), modelId: z.string(), api: z.string(), id: z.string(), expiresAt: z.number().finite().optional(), pollAfterMs: z.number().nonnegative().optional(), data: json.optional() }).strict().optional(), errorMessage: z.string().optional(), diagnostics: z.array(diagnostic).optional(), responseModel: z.string().optional(), responseId: z.string().optional(), providerThinkingLevel: z.string().optional(), thinkingLevel: z.enum(MODEL_THINKING_LEVELS).optional(), rawStopReason: z.string().optional(), endTurn: z.boolean().optional(), durationMs: z.number().nonnegative().optional(), timestamp: z.number().finite() }).strict(),
  z.object({ role: z.literal("toolResult"), toolCallId: z.string().min(1), toolName: z.string().min(1), content: z.array(z.union([text, image])), details: json.optional(), usage: usage.optional(), durationMs: z.number().nonnegative().optional(), nestedCalls: z.object({ calls: z.array(z.object({ id: z.string(), name: z.string(), arguments: z.record(z.string(), json).optional(), argumentsBytes: z.number().int().nonnegative().optional(), status: z.enum(["ok", "error", "unfinished"]), durationMs: z.number().nonnegative().optional(), error: z.string().optional() }).strict()), complete: z.boolean() }).strict().optional(), isError: z.boolean(), timestamp: z.number().finite() }).strict(),
  z.object({ role: z.literal("custom"), customType: z.string(), content, display: z.boolean(), details: json.optional(), timestamp: z.number().finite() }).strict(),
  z.object({ role: z.literal("bashExecution"), command: z.string(), output: z.string(), exitCode: z.number().int().nullable().optional(), cancelled: z.boolean(), truncated: z.boolean(), fullOutputPath: z.string().optional(), excludeFromContext: z.boolean().optional(), timestamp: z.number().finite() }).strict(),
]);
const base = { id: z.string().min(1), parentId: z.string().min(1).nullable(), timestamp: z.string().datetime({ offset: true }) };
export const header = z.object({ type: z.literal("session"), version: z.literal(3), id: z.string().min(1), timestamp: base.timestamp, cwd: z.string(), parentSession: z.string().optional() }).strict();
export const record = z.discriminatedUnion("type", [
  z.object({ ...base, type: z.literal("message"), message }).strict(),
  z.object({ ...base, type: z.literal("model_change"), provider: z.string().min(1), modelId: z.string().min(1) }).strict(),
  z.object({ ...base, type: z.literal("thinking_level_change"), thinkingLevel: z.enum(MODEL_THINKING_LEVELS) }).strict(),
  z.object({ ...base, type: z.literal("compaction"), summary: z.string(), firstKeptEntryId: z.string().min(1), tokensBefore: z.number().nonnegative(), details: json.optional(), usage: usage.optional(), fromHook: z.boolean().optional(), systemMessage: system.optional() }).strict(),
  z.object({ ...base, type: z.literal("context_edit"), targetId: z.string().min(1), replacement: z.object({ content: replacementContent }).strict().nullable() }).strict(),
  z.object({ ...base, type: z.literal("branch_summary"), fromId: z.string().min(1), summary: z.string(), details: json.optional(), usage: usage.optional(), fromHook: z.boolean().optional() }).strict(),
  z.object({ ...base, type: z.literal("custom"), customType: z.string(), data: json.optional() }).strict(),
  z.object({ ...base, type: z.literal("custom_message"), customType: z.string(), content, display: z.boolean(), details: json.optional() }).strict(),
  z.object({ ...base, type: z.literal("session_info"), name: z.string().optional() }).strict(),
  z.object({ ...base, type: z.literal("label"), targetId: z.string(), label: z.string().optional() }).strict(),
  z.object({ ...base, type: z.literal("usage"), kind: z.string(), provider: z.string(), model: z.string(), usage, note: z.string().optional() }).strict(),
]);

/** An explicit v3 DATA format, independent of the old runtime and its types. */
export type LegacyEntry = z.infer<typeof record>;
export type LegacyFileEntry = LegacyEntry | z.infer<typeof header>;
type LegacyEdit = Extract<LegacyEntry, { type: "context_edit" }>;
export const MAX_EDITS_PER_COMMIT = 128;

type ImportState = {
  hash: string; bytes: number; selected: string | null; codec?: import("./history-browser-data").PromiBrowserDataCodec; destinationCwd?: string; offset: number; next: number;
  archive: ConversationId | null; active: ConversationId | null; sealed: boolean;
  pending: { conversation: ConversationId; marker: EntryId; offset: number } | null;
};
export const LegacyImport = defineDoc<ImportState>({
  kind: "promi.legacy-import", version: 1, scope: "conversation", history: "latest", fork: "initial",
  initial: () => ({ hash: "", bytes: 0, selected: null, offset: 0, next: 0, archive: null, active: null, sealed: false, pending: null }),
  checkpointWhen: () => true,
});
type Fence = { target: ConversationId | null; tip: EntryId | null };
export const LegacyFence = defineDoc<Fence>({
  kind: "promi.legacy-fence", version: 1, scope: "conversation", history: "latest", fork: "initial",
  initial: () => ({ target: null, tip: null }), checkpointWhen: () => true,
});
type Mapping = { conversation: ConversationId | null; entry: EntryId | null; marker: EntryId | null };
export const LegacyMapping = defineDocFamily<Mapping, null>({
  kind: "promi.legacy-mapping", version: 1, family: true, scope: "conversation", history: "latest", fork: "initial",
  initial: () => ({ conversation: null, entry: null, marker: null }), checkpointWhen: () => true,
});

export const HistoricalGaps = defineDoc<{ hash: string; gaps: { child: string; missingParent: string }[] }>({
  kind: "promi.historical-gaps", version: 1, scope: "conversation", history: "latest", fork: "initial",
  initial: () => ({ hash: "", gaps: [] }), checkpointWhen: () => true,
});

/** Must run in the SAME native commit, before submit(tx, draft) or any other mutation.
 * Normal non-import chats need the host's separate fresh/ready admission state.
 */
export async function assertLegacySealed(tx: Tx, conversation: ConversationId): Promise<void> {
  const fence = await tx.doc(LegacyFence, conversation);
  if (fence.target === null) throw new Error("No legacy admission grant");
  if (fence.target !== null && (await tx.doc(HistoricalGaps, fence.target)).hash) throw new Error("Historical gap is read-only; explicit fresh start required");
  const state = await tx.doc(LegacyImport, fence.target);
  if (!state.sealed || state.active !== conversation) throw new Error("Legacy history is fenced");
}

/** Lexically canonical bounded absolute destination context; NOT a filesystem grant.
 * The host must separately authorize/canonicalize the existing directory. Header cwd
 * stays immutable provenance and is never resolved when this override is present. */
export const legacyDestinationCwdSchema = z.string().min(1).max(4096).refine(value => !value.includes("\0") && isAbsolute(value) && resolve(value) === value, "Canonical absolute destination cwd required");
export type LegacySourceIdentity = { readonly hash: string; readonly bytes: number; readonly selected: string | null; readonly codec?: import("./history-browser-data").PromiBrowserDataCodec; readonly destinationCwd?: string };

export interface FrozenLegacy {
  readonly hash: string;
  readonly bytes: Buffer;
  readonly entries: LegacyEntry[];
  readonly cwd: string;
  readonly selected: string | null;
}

/** Source opened read-only; never calls legacy load/open (which can rewrite migrated files). */
export async function freezeLegacy(source: string, selected?: string | null): Promise<FrozenLegacy> {
  const file = await open(source, constants.O_RDONLY | (process.platform === "win32" ? 0 : constants.O_NONBLOCK));
  let bytes: Buffer;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > MAX_SOURCE_BYTES) throw new Error(`Legacy source must be a regular file <= ${MAX_SOURCE_BYTES} bytes`);
    // Bounded even if an uncooperative writer grows the file after stat.
    const chunks: Buffer[] = [];
    let size = 0;
    for (;;) {
      const chunk = Buffer.alloc(Math.min(CHUNK_BYTES, MAX_SOURCE_BYTES + 1 - size));
      const { bytesRead } = await file.read(chunk);
      if (!bytesRead) break;
      size += bytesRead;
      if (size > MAX_SOURCE_BYTES) throw new Error("Legacy source grew beyond the explicit memory limit");
      chunks.push(chunk.subarray(0, bytesRead));
    }
    bytes = Buffer.concat(chunks);
    const after = await file.stat();
    if (stat.size !== bytes.length || stat.size !== after.size || stat.mtimeMs !== after.mtimeMs || stat.ctimeMs !== after.ctimeMs) throw new Error("Legacy source changed during freeze");
  } finally { await file.close(); }
  return parseLegacyBytes(bytes, selected);
}

/** Synchronous DATA-only counterpart for existing metadata backfill. No legacy engine,
 * source repair or file rewrite; a bounded descriptor read precedes strict parsing. */
export function freezeLegacySync(source: string, selected?: string | null): FrozenLegacy {
  const fd = openSync(source, constants.O_RDONLY | (process.platform === "win32" ? 0 : constants.O_NONBLOCK));
  try {
    const before = fstatSync(fd);
    if (!before.isFile() || before.size > MAX_SOURCE_BYTES) throw new Error("Legacy source exceeds the regular-file memory limit");
    const bytes = Buffer.alloc(before.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, length);
      if (!count) break;
      length += count;
    }
    const after = fstatSync(fd);
    if (length !== before.size || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) throw new Error("Legacy source changed during freeze");
    return parseLegacyBytes(bytes.subarray(0, length), selected);
  } finally { closeSync(fd); }
}

/** Bounded cold DATA reader; also accepts verified archive bytes after SQLite reopen. */
export function parseLegacyBytes(bytes: Buffer, selected?: string | null): FrozenLegacy {
  if (bytes.length > MAX_SOURCE_BYTES) throw new Error(`Legacy source exceeds ${MAX_SOURCE_BYTES} bytes`);
  const sourceText = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const lines = sourceText.split("\n").filter(line => line.trim().length > 0);
  if (!lines.length) throw new Error("Empty legacy source");
  const first = header.parse(JSON.parse(lines[0]!));
  // Strict parsing of the actual DATA; never open a legacy runtime or repair a file.
  const entries = lines.slice(1).map(line => record.parse(JSON.parse(line)));
  const byId = new Map<string, LegacyEntry>();
  for (const entry of entries) {
    if (byId.has(entry.id) || (entry.parentId !== null && !byId.has(entry.parentId))) throw new Error(`Duplicate, orphan or forward parent: ${entry.id}`);
    if (entry.type === "compaction") {
      let cursor = entry.parentId;
      // v3 appendCompaction(null) writes the compaction's OWN id as first-kept.
      let found = entry.firstKeptEntryId === entry.id;
      while (cursor !== null) {
        const ancestor = byId.get(cursor)!;
        if (cursor === entry.firstKeptEntryId) { found = true; break; }
        cursor = ancestor.parentId;
      }
      if (!found) throw new Error("Compaction firstKeptEntryId is not an ancestor or self");
    }
    if (entry.type === "message" && entry.message.role === "assistant") {
      const calls = entry.message.content.filter(part => part.type === "toolCall");
      if (new Set(calls.map(part => part.id)).size !== calls.length) throw new Error("Duplicate assistant tool call ID");
    }
    if (entry.type === "message" && entry.message.role === "toolResult") {
      const result = entry.message;
      let cursor = entry.parentId;
      let matched = false;
      while (cursor !== null) {
        const ancestor = byId.get(cursor)!;
        if (ancestor.type === "message") {
          const previous = ancestor.message;
          if (previous.role === "toolResult" && previous.toolCallId === result.toolCallId) throw new Error("Duplicate tool result");
          if (previous.role === "user") break;
          if (previous.role === "assistant") {
            matched = previous.content.some(part => part.type === "toolCall" && part.id === result.toolCallId && part.name === result.toolName);
            break;
          }
        }
        cursor = ancestor.parentId;
      }
      if (!matched) throw new Error("Unmatched legacy tool result");
    }
    if (entry.type === "context_edit") {
      const target = byId.get(entry.targetId);
      if (!target || !legacyPath(byId, entry.parentId).some(item => item.id === target.id)) throw new Error("Context edit target is not an ancestor");
      if (!(target.type === "custom_message" || (target.type === "message" && ["user", "assistant", "toolResult"].includes(target.message.role)))) throw new Error("Context edit target is not editable");
      // Validate the replacement against the actual target role, preserving metadata.
      legacyContribution(target, entry);
    }
    if (entry.type === "label" && !byId.has(entry.targetId)) throw new Error("Unknown label target");
    if (entry.type === "branch_summary" && !byId.has(entry.fromId)) throw new Error("Unknown branch summary origin");
    byId.set(entry.id, entry);
  }
  const leaf = selected === undefined ? entries.at(-1)?.id ?? null : selected;
  if (leaf !== null && !byId.has(leaf)) throw new Error("Unknown selected legacy leaf");
  return { bytes, hash: createHash("sha256").update(bytes).digest("hex"), entries, cwd: first.cwd, selected: leaf };
}

function legacyPath(byId: ReadonlyMap<string, LegacyEntry>, leaf: string | null): LegacyEntry[] {
  const path: LegacyEntry[] = [];
  const seen = new Set<string>();
  while (leaf !== null) {
    if (seen.has(leaf)) throw new Error("Legacy parent cycle");
    seen.add(leaf);
    const entry = byId.get(leaf);
    if (!entry) throw new Error("Unknown legacy ancestor/leaf");
    path.push(entry); leaf = entry.parentId;
  }
  return path.reverse();
}

/** Data-only conversion specified by v3. No extensions, model work, or legacy SDK. */
export function legacyContribution(entry: LegacyEntry, edit?: LegacyEdit): Message[] {
  if (edit?.replacement === null) return [];
  const replacement = edit?.replacement?.content;
  const timestamp = Date.parse(entry.timestamp);
  if (entry.type === "custom_message") {
    const value = replacement === undefined ? entry.content : content.parse(replacement);
    return [{ role: "user", content: typeof value === "string" ? [{ type: "text", text: value }] : value, timestamp }];
  }
  if (entry.type === "branch_summary") return entry.summary ? [{ role: "user", content: [{ type: "text", text: `The following is a summary of a branch that this conversation came back from:\n\n<summary>\n${entry.summary}</summary>` }], timestamp }] : [];
  if (entry.type === "compaction") {
    const summary: Message = { role: "user", content: [{ type: "text", text: `The conversation history before this point was compacted into the following summary:\n\n<summary>\n${entry.summary}\n</summary>` }], timestamp };
    return entry.systemMessage ? [entry.systemMessage, summary] : [summary];
  }
  if (entry.type !== "message") return [];
  const message = entry.message;
  switch (message.role) {
    case "custom": {
      const value = message.content;
      return [{ role: "user", content: typeof value === "string" ? [{ type: "text", text: value }] : value, timestamp: message.timestamp }];
    }
    case "bashExecution": {
      if (message.excludeFromContext) return [];
      let value = `Ran \`${message.command}\`\n`;
      value += message.output ? `\`\`\`\n${message.output}\n\`\`\`` : "(no output)";
      if (message.cancelled) value += "\n\n(command cancelled)";
      else if (message.exitCode != null && message.exitCode !== 0) value += `\n\nCommand exited with code ${message.exitCode}`;
      if (message.truncated && message.fullOutputPath) value += `\n\n[Output truncated. Full output: ${message.fullOutputPath}]`;
      return [{ role: "user", content: [{ type: "text", text: value }], timestamp: message.timestamp }];
    }
    case "system": return [message];
    case "user": return [{ ...message, content: replacement === undefined ? message.content : content.parse(replacement) }];
    case "assistant": return [{ ...message, content: replacement === undefined ? message.content : assistantContent.parse(typeof replacement === "string" ? [{ type: "text", text: replacement }] : replacement) }];
    case "toolResult": return [{ ...message, content: replacement === undefined ? message.content : z.array(z.union([text, image])).parse(typeof replacement === "string" ? [{ type: "text", text: replacement }] : replacement) }];
  }
}

/** Canonical v3 projection, before native normalization (tool ordering/excluded stop
 * reasons/leading system). Useful to cold readers without any installed legacy SDK.
 * A newest compaction selects [checkpoint+summary, kept non-system entries, suffix].
 * Context edits are collected only from that window, newest edit per target wins.
 */
export function projectLegacyContext(entries: readonly LegacyEntry[], leaf: string | null = entries.at(-1)?.id ?? null) {
  const path = legacyPath(new Map(entries.map(entry => [entry.id, entry])), leaf);
  const index = path.findLastIndex(entry => entry.type === "compaction");
  let active = path;
  if (index !== -1) {
    const compaction = path[index]!;
    if (compaction.type !== "compaction") throw new Error("Invalid compaction index");
    const start = path.findIndex(entry => entry.id === compaction.firstKeptEntryId);
    if (start < 0 || start > index) throw new Error("Invalid compaction head");
    active = [compaction, ...path.slice(start, index).filter(entry => !(entry.type === "message" && entry.message.role === "system")), ...path.slice(index + 1)];
  }
  const edits = new Map<string, LegacyEdit>();
  for (const entry of active) if (entry.type === "context_edit") edits.set(entry.targetId, entry);
  const projected = active.map((entry, i) => ({ entry, model: entry.type === "compaction" && i !== 0 ? [] : legacyContribution(entry, edits.get(entry.id)) }));
  return { entries: projected, messages: projected.flatMap(item => item.model) };
}

export type Repair = { legacyId: string; model: Message[] };
/** Native edits on retained older head markers still count; v3 edit scope is the
 * NEW active legacy window. Reset every retained target ever edited on the path,
 * including targets whose former edit/repair marker falls outside that window.
 * Retained raw system deltas must be omitted in favor of the new checkpoint.
 */
function compactionRepairs(entries: readonly LegacyEntry[], entry: Extract<LegacyEntry, { type: "compaction" }>): Repair[] {
  const path = legacyPath(new Map(entries.map(item => [item.id, item])), entry.id);
  const projection = projectLegacyContext(entries, entry.id);
  const affected = new Set(path.flatMap(item => item.type === "context_edit" ? [item.targetId] : []));
  const repairs: Repair[] = [];
  const start = path.findIndex(item => item.id === entry.firstKeptEntryId);
  for (const retained of path.slice(start, -1)) {
    if (retained.type === "message" && retained.message.role === "system") repairs.push({ legacyId: retained.id, model: [] });
    else if (affected.has(retained.id)) repairs.push({ legacyId: retained.id, model: projection.entries.find(item => item.entry.id === retained.id)?.model ?? [] });
  }
  return repairs;
}

async function nativeRepairs(tx: Tx, target: ConversationId, repairs: readonly Repair[]): Promise<ContextEdit[]> {
  const edits: ContextEdit[] = [];
  for (const repair of repairs) {
    const mapping = await tx.doc(LegacyMapping, target, key(repair.legacyId), null);
    if (mapping.entry === null) throw new Error("Missing native edit target mapping");
    edits.push(repair.model.length ? { target: mapping.entry, action: "replace", messages: repair.model } : { target: mapping.entry, action: "omit" });
  }
  return edits;
}

function key(id: string): string { return `id:${id}`; }
async function checkIdle(tx: Tx, conversation: ConversationId, expected: EntryId | null): Promise<void> {
  const live = await tx.doc(LiveDoc, conversation);
  const inbox = await tx.doc(InboxDoc, conversation);
  const tasks = await tx.scanTasks({ conversationId: conversation }, 1);
  const tip = await tx.latestEntryId(conversation);
  if (live.run || live.generation || live.compactions?.length || inbox.items.length || tasks.items.length || (tip ?? null) !== expected) throw new Error("Target not fresh/idle or import history conflict");
}

/** One bounded checkpoint. Reopen and call again after any interrupted call.
 * Every call refreezes/revalidates the supplied OFFLINE source; changed bytes fail closed.
 * selected must be the frozen legacy leaf from the host snapshot (null means before root).
 * Returns the selected native conversation ONLY after sealing.
 */
export async function importLegacyBatch(
  harness: Harness, target: ConversationId, source: string, context: Context,
  options: { selected?: string | null; batchSize?: number; expected?: LegacySourceIdentity } = {},
): Promise<{ sealed: boolean; active: ConversationId | null }> {
  const batchSize = options.batchSize ?? 64;
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 256) throw new Error("batchSize must be 1..256");
  const expected = options.expected && { ...options.expected };
  const frozen = await freezeLegacy(source, options.selected);
  return importPreparedLegacyBatch(harness, target, {
    hash: frozen.hash, bytes: frozen.bytes, cwd: frozen.cwd, selected: frozen.selected,
    entries: { length: frozen.entries.length, at: i => frozen.entries[i], findId: id => frozen.entries.find(e => e.id === id) },
    repairs: entry => compactionRepairs(frozen.entries, entry),
  }, context, { batchSize, expected });
}

/** Internal DATA adapter: implementations must validate the ENTIRE immutable source before use. */
export interface PreparedLegacy {
  readonly historicalGaps?: readonly { child: string; missingParent: string }[];
  readonly codec?: import("./history-browser-data").PromiBrowserDataCodec;
  customData?(entry: LegacyEntry): Record<string, import("./native").JsonValue> | undefined;
  readonly hash: string; readonly cwd: string; readonly selected: string | null;
  readonly bytes: { readonly length: number; subarray(start: number, end: number): Buffer };
  readonly entries: { readonly length: number; at(i: number): LegacyEntry | undefined; findId(id: string): LegacyEntry | undefined };
  repairs(entry: Extract<LegacyEntry, { type: "compaction" }>): { readonly length: number; slice(start: number, end: number): Repair[] };
}
export async function importPreparedLegacyBatch(
  harness: Harness, target: ConversationId, frozen: PreparedLegacy, context: Context,
  options: { batchSize?: number; expected?: LegacySourceIdentity; beforeCommit?: () => void } = {},
): Promise<{ sealed: boolean; active: ConversationId | null }> {
  const batchSize = options.batchSize ?? 64;
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 256) throw new Error("batchSize must be 1..256");
  const expected = options.expected && { ...options.expected };
  const codec = frozen.codec;
  const destinationCwd = expected?.destinationCwd === undefined ? undefined : legacyDestinationCwdSchema.parse(expected.destinationCwd);
  const cwd = destinationCwd ?? frozen.cwd;
  const gaps = frozen.historicalGaps ?? [];
  if (gaps.length && codec !== undefined) throw new Error("Mutually exclusive history modes");
  const gapHash = gaps.length ? createHash("sha256").update(JSON.stringify(gaps)).digest("hex") : "";
  if (codec !== undefined && !frozen.customData) throw new Error("Browser DATA provenance reader required");
  if (codec !== undefined && codec !== "promi-browser-data-v1") throw new Error("Unknown legacy DATA codec");
  if (expected && codec !== expected.codec) throw new Error("Legacy DATA codec differs from its admitted immutable intent");
  if (expected && (frozen.hash !== expected.hash || frozen.bytes.length !== expected.bytes || frozen.selected !== expected.selected)) throw new Error("Legacy source differs from its admitted immutable intent");
  return harness.commit(async tx => {
    options.beforeCommit?.();
    const provenance = await tx.doc(HistoricalGaps, target);
    const state = await tx.doc(LegacyImport, target);
    if (state.hash && (provenance.hash !== (gaps.length ? frozen.hash : "") || (provenance.gaps.length ? createHash("sha256").update(JSON.stringify(provenance.gaps)).digest("hex") : "") !== gapHash)) throw new Error("Historical gap intent conflict");
    if (state.hash && state.codec !== codec) throw new Error("Legacy DATA codec checkpoint conflict");
    if (state.hash && state.destinationCwd !== destinationCwd) throw new Error("Legacy destination cwd checkpoint conflict");
    if (state.hash && (state.hash !== frozen.hash || state.bytes !== frozen.bytes.length || state.selected !== frozen.selected)) throw new Error("Legacy source hash/selection conflict");
    if (state.sealed) return { sealed: true, active: state.active };
    if (!state.hash) {
      const conversation = await tx.conversation(target);
      if (!conversation || conversation.parent || conversation.owner) throw new Error("Import needs a fresh ownerless target");
      await checkIdle(tx, target, null);
      const fence = await tx.doc(LegacyFence, target);
      if (fence.target !== null) throw new Error("Target already claimed");
      fence.target = target;
      provenance.hash = gaps.length ? frozen.hash : "";
      provenance.gaps = gaps.map(g => ({ ...g }));
      state.hash = frozen.hash; state.bytes = frozen.bytes.length; state.selected = frozen.selected;
      if (codec !== undefined) state.codec = codec;
      if (destinationCwd !== undefined) state.destinationCwd = destinationCwd;
      const archive = await tx.createConversation({ ownership: { kind: "ownerless" } });
      (await tx.doc(LegacyFence, archive.id)).target = target;
      state.archive = archive.id;
      await configure(tx, target, { cwd, model: null, thinkingLevel: "off" });
      if (destinationCwd !== undefined) await configure(tx, archive.id, { cwd, model: null, thinkingLevel: "off" });
      return { sealed: false, active: null };
    }
    if (state.archive === null || !Number.isSafeInteger(state.offset) || state.offset < 0 || state.offset > frozen.bytes.length || !Number.isSafeInteger(state.next) || state.next < 0 || state.next > frozen.entries.length) throw new Error("Invalid import checkpoint");
    if (state.offset < frozen.bytes.length) {
      const fence = await tx.doc(LegacyFence, state.archive);
      await checkIdle(tx, state.archive, fence.tip);
      for (let i = 0; i < batchSize && state.offset < frozen.bytes.length; i++) {
        const start = state.offset;
        const end = Math.min(start + CHUNK_BYTES, frozen.bytes.length);
        const saved = await tx.appendEntry(state.archive, { kind: "promi.legacy-bytes", data: { offset: start, base64: frozen.bytes.subarray(start, end).toString("base64") } });
        fence.tip = saved.id; state.offset = end;
      }
      return { sealed: false, active: null };
    }
    // One legacy record per transaction: forks must read committed rewindable agent
    // state, and table reads cannot follow writes. batchSize bounds archive batches;
    // record batches are deliberately one, not an unbounded import transaction.
    const entry = frozen.entries.at(state.next);
    if (entry) {
      const map = await tx.doc(LegacyMapping, target, key(entry.id), null);
      if (map.entry !== null) throw new Error("Mapping/checkpoint conflict");
      const repairs = entry.type === "compaction" ? frozen.repairs(entry) : [];
      if (state.pending !== null) {
        const pending = state.pending;
        if (entry.type !== "compaction" || pending.offset < 1 || pending.offset >= repairs.length || map.marker !== pending.marker || map.conversation !== pending.conversation) throw new Error("Compaction repair checkpoint conflict");
        const pendingFence = await tx.doc(LegacyFence, pending.conversation);
        await checkIdle(tx, pending.conversation, pendingFence.tip);
        const end = Math.min(pending.offset + MAX_EDITS_PER_COMMIT, repairs.length);
        const edits = await nativeRepairs(tx, target, repairs.slice(pending.offset, end));
        const saved = await tx.appendEntry(pending.conversation, { kind: "promi.legacy-compaction-repair", data: { legacyId: entry.id, offset: pending.offset }, edits });
        pendingFence.tip = saved.id;
        if (end === repairs.length) { map.entry = saved.id; state.pending = null; state.next++; }
        else pending.offset = end;
        return { sealed: false, active: null };
      }
      if (map.marker !== null || map.conversation !== null) throw new Error("Incomplete mapping without repair checkpoint");
      const detached = gaps.some(g => g.child === entry.id && g.missingParent === entry.parentId);
      const parent = entry.parentId === null || detached ? null : await tx.doc(LegacyMapping, target, key(entry.parentId), null);
      if (parent && (parent.entry === null || parent.conversation === null)) throw new Error("Missing parent checkpoint");
      let conversation = parent?.conversation ?? target;
      const fence = await tx.doc(LegacyFence, conversation);
      await checkIdle(tx, conversation, fence.tip);
      let head: EntryId | "self" | undefined;
      let edits: ContextEdit[] = [];
      if (entry.type === "compaction") {
        if (entry.firstKeptEntryId === entry.id) head = "self";
        else {
          const kept = await tx.doc(LegacyMapping, target, key(entry.firstKeptEntryId), null);
          if (kept.entry === null) throw new Error("Missing compaction head mapping");
          head = kept.entry;
        }
        edits = await nativeRepairs(tx, target, repairs.slice(0, MAX_EDITS_PER_COMMIT));
      } else if (entry.type === "context_edit") {
        const original = frozen.entries.findId(entry.targetId);
        if (!original) throw new Error("Unknown context edit target");
        edits = await nativeRepairs(tx, target, [{ legacyId: original.id, model: legacyContribution(original, entry) }]);
      }
      // Fork only when this record does not extend its parent's current tip.
      if (parent && fence.tip !== parent.entry) {
        const fork = await tx.forkConversation(conversation, parent.entry!, { ownership: { kind: "ownerless" } });
        conversation = fork.id;
        if (destinationCwd !== undefined) await configure(tx, conversation, { cwd });
      } else if (detached || (!parent && fence.tip !== null)) {
        conversation = (await tx.createConversation({ ownership: { kind: "ownerless" } })).id;
        await configure(tx, conversation, { cwd, thinkingLevel: "off", ...(detached ? { model: null } : {}) });
      }
      const destinationFence = await tx.doc(LegacyFence, conversation);
      destinationFence.target = target;
      if (entry.type === "model_change") await configure(tx, conversation, { model: { provider: entry.provider, modelId: entry.modelId } });
      if (entry.type === "message" && entry.message.role === "assistant") await configure(tx, conversation, { model: { provider: entry.message.provider, modelId: entry.message.model } });
      if (entry.type === "thinking_level_change") {
        const level = z.enum(MODEL_THINKING_LEVELS).parse(entry.thinkingLevel);
        await configure(tx, conversation, { thinkingLevel: level });
      }
      // Raw JSON lives in the byte archive. data is provenance only; no arbitrary
      // legacy extension state is installed or executed in the new runtime.
      const model = legacyContribution(entry);
      const custom = entry.type === "custom_message" ? entry : entry.type === "message" && entry.message.role === "custom" ? entry.message : undefined;
      const saved = await tx.appendEntry(conversation, {
        // Historical custom data is never installed as extension/task authority.
        // A distinct kind lets product presentation retain honest attribution.
        kind: custom ? "promi.legacy-custom" : entry.type === "compaction" ? "promi.legacy-compaction" : "promi.legacy-entry",
        data: { legacyId: entry.id, parentId: entry.parentId, type: entry.type, timestamp: entry.timestamp, ...(gaps.length ? { historicalGap: true, detachedNativeRoot: detached, sourceHash: frozen.hash } : {}), ...(custom ? frozen.customData?.(entry) ?? { customType: custom.customType, display: custom.display, ...(custom.details === undefined ? {} : { details: custom.details }) } : {}) },
        ...(model.length ? { model } : {}),
        ...(head === undefined ? {} : { head }),
        ...(edits.length ? { edits } : {}),
      });
      destinationFence.tip = saved.id; map.marker = saved.id; map.conversation = conversation;
      if (repairs.length > MAX_EDITS_PER_COMMIT) {
        state.pending = { conversation, marker: saved.id, offset: MAX_EDITS_PER_COMMIT };
      } else { map.entry = saved.id; state.next++; }
      return { sealed: false, active: null };
    }
    if (state.pending !== null) throw new Error("Unfinished compaction checkpoint");
    await checkIdle(tx, state.archive, (await tx.doc(LegacyFence, state.archive)).tip);
    let active = target;
    if (frozen.selected !== null) {
      const selected = await tx.doc(LegacyMapping, target, key(frozen.selected), null);
      if (selected.conversation === null || selected.entry === null) throw new Error("Selected leaf not imported");
      active = selected.conversation;
      const fence = await tx.doc(LegacyFence, active);
      await checkIdle(tx, active, fence.tip);
      if (fence.tip !== selected.entry) {
        active = (await tx.forkConversation(active, selected.entry, { ownership: { kind: "ownerless" } })).id;
        if (destinationCwd !== undefined) await configure(tx, active, { cwd });
        const selectedFence = await tx.doc(LegacyFence, active);
        selectedFence.target = target; selectedFence.tip = selected.entry;
      }
    } else {
      await checkIdle(tx, target, (await tx.doc(LegacyFence, target)).tip);
      if (frozen.entries.length) {
        active = (await tx.createConversation({ ownership: { kind: "ownerless" } })).id;
        (await tx.doc(LegacyFence, active)).target = target;
        await configure(tx, active, { cwd, thinkingLevel: "off" });
      }
    }
    state.active = active; state.sealed = true;
    return { sealed: true, active };
  }, context, options.beforeCommit ? { beforeCommit: options.beforeCommit } : undefined);
}

/** Recovery readers page the archive with native entries(), concatenate decoded chunks
 * in offset order, and verify bytes/hash. No transcript text is exposed to a model. */
export function decodeLegacyChunk(data: JsonValue | undefined): { offset: number; bytes: Buffer } {
  const chunk = z.object({ offset: z.number().int().nonnegative(), base64: z.string() }).strict().parse(data);
  const bytes = Buffer.from(chunk.base64, "base64");
  if (bytes.toString("base64") !== chunk.base64) throw new Error("Noncanonical/corrupt archive base64");
  return { offset: chunk.offset, bytes };
}

/** Page the recovery archive without loading it all into memory. Caller MUST consume
 * to completion for final count/hash verification, and only publish an export after
 * that verification (write a private temporary destination, then approved rename).
 */
export async function* readLegacyArchive(harness: Harness, target: ConversationId, context: Context): AsyncGenerator<Buffer> {
  const state = await harness.snapshot(LegacyImport, target, context);
  if (!state?.sealed || state.archive === null) throw new Error("Recovery archive not sealed");
  const archive = await harness.conversation(state.archive, context);
  if (!archive) throw new Error("Recovery archive missing");
  let cursor: Cursor | undefined;
  let offset = 0;
  const hash = createHash("sha256");
  do {
    const page = await archive.entries({ order: "ascending" }, 64, cursor, context);
    for (const entry of page.items) {
      if (entry.kind !== "promi.legacy-bytes" || entry.model !== undefined) throw new Error("Unexpected recovery archive entry");
      const chunk = decodeLegacyChunk(entry.data);
      if (chunk.offset !== offset || chunk.bytes.length === 0 || chunk.bytes.length > CHUNK_BYTES) throw new Error("Recovery archive offset/size conflict");
      offset += chunk.bytes.length; hash.update(chunk.bytes);
      yield chunk.bytes;
    }
    cursor = page.next;
  } while (cursor !== undefined);
  if (offset !== state.bytes || hash.digest("hex") !== state.hash) throw new Error("Recovery archive hash/length conflict");
}
