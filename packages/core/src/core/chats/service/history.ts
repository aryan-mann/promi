import { realpathSync } from "node:fs";
import { sep } from "node:path";
import * as P from "@promi/protocol";
import type { Cursor, EntryRecord } from "@promi/runtime/native";
import { freezeLegacy, readLegacyArchive, type FrozenLegacy } from "@promi/runtime/history";
import { assertSupportedLegacyCustom } from "../../../scripts/migration/offline-legacy-custom.js";
import { AppError } from "../../transport/errors.js";
import { bg, ProductChat, hash, rowIdentity } from "../../system/product-tools/state.js";
import { attributedInput } from "../../system/product-tools/notifications.js";
import { HistoryImports } from "../history-intent.js";
import { attributedTranscript, productSnapshot } from "../observation.js";
import { toolUsageHint } from "../../models/tool-usage.js";
import { isContextEntry, projectDurableEntries } from "../projection.js";
import { detectImageContentType } from "../../filesystem/local-images.js";
import type { StoredSession } from "../session-store.js";
import type { NativeProductActor, NativePromiServiceOptions } from "./options.js";
import { parseDurableMessageId, transcriptEntry } from "./transcript-entry.js";
import type { ChatServicePorts } from "./ports.js";

type HistoryHost = Pick<ChatServicePorts, "require" | "changed" | "source" | "reconcileRow" | "retireObservation">;

export class ChatHistory {
  constructor(private readonly options: NativePromiServiceOptions, private readonly host: HistoryHost) {}
  /** Visible-text search. Across threads: one hit per thread (title or first matching message).
   * Inside one thread (withinThread): every matching message, newest first, with its message id. */
  async searchChats(query: string, explicitIds?: readonly string[], options: { archived?: boolean; withinThread?: boolean; agentContext?: boolean } = {}): Promise<(P.ChatSearchResult & { messageId?: string; role?: string; timestamp?: number })[]> {
    const terms = query.trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean);
    if (!terms.length) return [];
    const results: (P.ChatSearchResult & { messageId?: string; role?: string; timestamp?: number })[] = [];
    const rows = (explicitIds ? this.options.store.list().filter(r => explicitIds.includes(r.id)) : this.options.store.productMetadata())
      .filter(r => r.kind === "chat" && (explicitIds || options.archived !== false || !r.archived)).sort((a, b) => b.updatedAt - a.updatedAt);
    if (explicitIds && !rows.length) throw new Error("Unknown thread");
    for (const row of rows) {
      const base = { chatId: row.id, title: row.title, archived: row.archived, updatedAt: row.updatedAt };
      if (options.withinThread) {
        for await (const item of this.visibleMessages(row.id, options.agentContext)) {
          if (terms.every(t => item.text.toLocaleLowerCase().includes(t))) results.push({ ...base, snippet: searchSnippet(item, terms, options.agentContext), messageId: item.id, role: item.role, timestamp: item.timestamp });
          if (results.length === 100) break;
        }
        continue;
      }
      const title = row.title.toLocaleLowerCase(); let snippet: string | undefined;
      if (!terms.every(t => title.includes(t))) {
        if (row.surface) continue; // No transcript; only the title can match.
        for await (const item of this.visibleMessages(row.id, options.agentContext)) {
          if (terms.every(t => item.text.toLocaleLowerCase().includes(t))) { snippet = searchSnippet(item, terms, options.agentContext); break; }
        }
        if (!snippet) continue;
      }
      results.push({ ...base, ...(snippet ? { snippet } : {}) });
      if (results.length === 30) break;
    }
    return results;
  }
  private async *visibleMessages(id: string, agentContext = false): AsyncGenerator<{ id: string; role: "user" | "assistant" | "notification"; text: string; timestamp: number }> {
    const row = this.host.require(id);
    if (!await this.usesNativeHistory(id)) {
      const frozen = await freezeLegacy(row.sessionFile), byId = new Map(frozen.entries.map(e => [e.id, e])); let leaf = frozen.selected;
      while (leaf !== null) {
        const entry = byId.get(leaf); if (!entry) throw new Error("Broken legacy branch"); leaf = entry.parentId;
        if (entry.type !== "message") continue;
        const m = entry.message;
        if (m.role !== "user" && m.role !== "assistant") continue;
        const text = typeof m.content === "string" ? m.content : m.content.filter(b => b.type === "text").map(b => b.text).join("\n");
        if (text) yield { id: `legacy-${entry.id}`, role: m.role, text, timestamp: m.timestamp };
      }
      return;
    }
    const chat = await this.options.native.conversation(id); let cursor: Cursor | undefined;
    do {
      const page = await chat.entries({ order: "descending" }, 200, cursor, bg);
      for (const entry of page.items) {
        if (isContextEntry(entry) || entry.kind === "promi.notification-review") continue;
        if (!agentContext || entry.kind === "promi.legacy-custom") {
          const attribution = attributedInput(entry, row.id, row.title, agentContext);
          if (attribution === "hidden" || (entry.kind === "promi.legacy-custom" && !attribution)) continue;
          if (attribution) {
            const item = P.sessionHistoryItemSchema.parse({ ...Object(attribution), id: `d-${entry.id}-0`, timestamp: entry.model?.[0]?.timestamp ?? 0, role: "notification" });
            if (item.role === "notification") yield { id: item.id, role: "notification", text: agentContext ? item.content : [item.title, item.summary].filter(Boolean).join("\n"), timestamp: item.timestamp };
            continue;
          }
        }
        for (const [index, m] of (entry.model ?? []).entries()) {
          if (m.role !== "user" && m.role !== "assistant") continue;
          const text = typeof m.content === "string" ? m.content : m.content.filter(b => b.type === "text").map(b => b.text).join("\n");
          if (text) yield { id: `d-${entry.id}-${index}`, role: entry.kind === "promi.notification" || entry.kind === "promi.scheduled-return" ? "notification" : entry.kind === "promi.automation" || entry.kind === "promi.handoff" ? "assistant" : m.role, text, timestamp: m.timestamp };
        }
      }
      cursor = page.next;
    } while (cursor);
  }
  async readMessages(actor: NativeProductActor, id: string, offset = 0, limit = 50) {
    await this.host.source(actor); this.host.require(id);
    if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("Invalid message page");
    const rows: Awaited<ReturnType<ChatHistory["messagePage"]>> = await this.messagePage(id, offset, limit);
    return rows;
  }
  private async messagePage(id: string, offset: number, limit: number) {
    const messages: { id: string; role: "user" | "assistant" | "notification"; text: string; timestamp: number }[] = [];
    let skipped = 0, more = false, bytes = 0;
    for await (const message of this.visibleMessages(id, true)) {
      if (skipped++ < offset) continue;
      if (!messages.length && Buffer.byteLength(message.text) > 256 * 1024) throw new Error("This message exceeds the bounded thread-read page; use the authenticated history/export surface");
      if (messages.length === limit || bytes + Buffer.byteLength(message.text) > 256 * 1024) { more = true; break; }
      messages.push(message); bytes += Buffer.byteLength(message.text);
    }
    return { messages: messages.reverse(), nextOffset: more ? offset + messages.length : null, order: "newest-page-chronological" as const };
  }
  /** Explicit approved import: offline parsing does not activate any plugin/tool/model. */
  async historyImportStatus(id: string) {
    this.host.require(id);
    const item = (await this.options.native.engine.snapshot(HistoryImports, bg))?.items.find(i => i.publicId === id);
    return item ? { hash: item.hash, bytes: item.bytes, selected: item.selected, phase: item.phase } : undefined;
  }
  async importLegacyChat(id: string, sourcePath: string, approvedHash: string, selected?: string | null) {
    this.options.lifecycle.assertAdmission();
    this.host.require(id);
    const source = realpathSync(sourcePath), rootDirectory = realpathSync(this.options.historySnapshotsDirectory);
    if (!source.startsWith(rootDirectory + sep)) throw new Error("Import requires an approved immutable offline snapshot inside the private staging root");
    const frozen = await freezeLegacy(source, selected);
    if (frozen.hash !== approvedHash) throw new Error("Offline history changed since approval; no import was started");
    assertSupportedLegacyCustom(frozen.entries);
    const row = this.host.require(id), identity = rowIdentity(row);
    let intent = (await this.options.native.engine.snapshot(HistoryImports, bg))?.items.find(i => i.publicId === id);
    if (intent && (intent.hash !== frozen.hash || intent.selected !== frozen.selected || intent.rowIdentity !== identity || intent.source !== source)) throw new Error("History import intent conflicts with its durable receipt");
    if (intent?.phase === "reconciled") return;
    if (!intent) {
      const original = await this.options.native.create(id, { cwd: frozen.cwd }, hash({ import: frozen.hash, selected: frozen.selected, publicId: id }));
      await this.options.native.engine.commit(async tx => {
        const journal = await tx.doc(HistoryImports);
        if (journal.items.some(i => i.publicId === id)) throw new Error("Another import claimed this product identity");
        journal.items.push({ publicId: id, rowIdentity: identity, hash: frozen.hash, selected: frozen.selected, source, sourceSessionFile: row.sessionFile, bytes: frozen.bytes.length, root: original.id, active: null, phase: "importing" });
      }, bg);
      intent = (await this.options.native.engine.snapshot(HistoryImports, bg))?.items.find(i => i.publicId === id);
    }
    if (!intent) throw new Error("History import intent was not persisted");
    const descriptor = { hash: frozen.hash, bytes: frozen.bytes.length, selected: frozen.selected };
    const target = await this.options.native.beginLegacyImport(id, descriptor);
    if (target !== intent.root) throw new Error("Native import target differs from its product intent");
    let result;
    do {
      result = await this.options.native.advanceLegacyImport(id, source, 64, async (tx, active) => {
        const migration = (await tx.doc(HistoryImports)).items.find(i => i.publicId === id);
        if (!migration || migration.root !== target || migration.hash !== descriptor.hash || migration.bytes !== descriptor.bytes
          || migration.selected !== descriptor.selected || migration.rowIdentity !== identity || rowIdentity(this.host.require(id)) !== identity) throw new Error("Import owner metadata changed");
        migration.active = active; migration.phase = "sealed";
        const state = await tx.doc(ProductChat, active);
        state.publicId = id; state.rowIdentity = identity; state.legacy = true; state.phase = "preparing";
      });
    } while (!result.sealed);
    // Product IDs/source metadata are unchanged. The second native commit reconciles
    // those actual product bytes; it is not a claim of cross-database atomicity.
    await this.host.reconcileRow(id); await this.host.retireObservation(id); this.host.changed("chats");
  }
  private async usesNativeHistory(id: string) { return !this.host.require(id).sessionFile || (await this.historyImportStatus(id))?.phase === "reconciled"; }
  async *exportLegacyArchive(id: string) {
    this.host.require(id); const imported = (await this.options.native.engine.snapshot(HistoryImports, bg))?.items.find(i => i.publicId === id);
    if (!imported || imported.phase !== "reconciled") throw new Error("No sealed history archive is available");
    yield* readLegacyArchive(this.options.native.engine, imported.root, bg);
  }
  async getDebugTranscript(id: string) {
    const row = this.host.require(id); if (!await this.usesNativeHistory(id)) return (await freezeLegacy(row.sessionFile)).bytes.toString("utf8");
    const c = await this.options.native.conversation(id); let cursor: Cursor | undefined, output = "";
    do { const page = await c.entries({ order: "ascending" }, 100, cursor, bg); for (const e of page.items) { output += JSON.stringify(e) + "\n"; if (Buffer.byteLength(output) > 64 * 1024 * 1024) throw new Error("Debug transcript exceeds the 64 MiB export limit"); } cursor = page.next; } while (cursor);
    return output;
  }
  async getSessionTrajectory(id: string): Promise<P.SessionTrajectory> {
    const row = this.host.require(id); if (!await this.usesNativeHistory(id)) return legacyTrajectory(row, await freezeLegacy(row.sessionFile));
    const c = await this.options.native.conversation(id), watch = await c.watch(bg, { min: 160, max: 160 });
    try {
      const { transcript } = productSnapshot(watch.value, row, 0);
      // Version only the bounded projection being returned. Raw entries can contain
      // much larger invisible tool payloads and omit live streaming updates.
      return { sessionId: id, title: row.title, updatedAt: row.updatedAt, revision: hash(transcript), items: transcript };
    }
    finally { await watch.stop(); }
  }
  async listSessionHistory(id: string, before?: string, limit = 80): Promise<P.SessionHistory> {
    const row = this.host.require(id);
    const c = await this.options.native.conversation(id);
    const boundary = before === undefined ? undefined : parseDurableMessageId(before);
    const count = Math.min(160, Math.max(1, limit));
    const items: P.SessionHistoryItem[] = [];
    const budget = 4 * 1024 * 1024;
    let bytes = 2;
    let turn: EntryRecord[] = [];
    const consumeTurn = () => {
      const entries = turn.reverse();
      turn = [];
      const projected = attributedTranscript(projectDurableEntries(entries).transcript, entries, row);
      for (const item of projected.reverse()) {
        const itemBytes = Buffer.byteLength(JSON.stringify(item)) + (items.length ? 1 : 0);
        // An individual large text item gets its own page.
        if (items.length >= count || (items.length > 0 && bytes + itemBytes > budget)) return true;
        items.push(P.sessionHistoryItemSchema.parse(item));
        bytes += itemBytes;
      }
      return false;
    };
    const finish = (hasMore: boolean) => ({
      nextBefore: hasMore ? items.at(-1)?.id ?? null : null,
      items: items.reverse(),
    });
    let cursor: Cursor | undefined;
    let first = true;
    do {
      const page = await c.entries({ order: "descending", maxEntryId: boundary?.entryId }, 64, cursor, bg);
      for (const entry of page.items) {
        if (first && boundary && (entry.id !== boundary.entryId || !entry.model?.[boundary.index])) {
          throw new Error("History cursor is not in this branch");
        }
        const model = first && boundary ? entry.model?.slice(0, boundary.index) : entry.model;
        first = false;
        if (!model?.length) continue;
        turn.push(model === entry.model ? entry : { ...entry, model });
        // A tool result may need its assistant call from an older storage page.
        // Other messages can be emitted immediately unless an earlier read left such a result pending.
        if ((turn.length === 1 && model.every(message => message.role !== "toolResult")) ||
          (!isContextEntry(entry) &&
            model.some(message => message.role === "user"))) {
          if (consumeTurn()) return finish(true);
        }
      }
      cursor = page.next;
    } while (cursor);
    if (first && boundary) throw new Error("History cursor is not in this branch");
    return finish(consumeTurn());
  }
  async readTranscriptImage(id: string, messageId: string, index: number) {
    const row = this.host.require(id);
    const c = await this.options.native.conversation(id);
    const { entry, index: partIndex } = await transcriptEntry(c, messageId);
    const visible = entry && !isContextEntry(entry) &&
      (partIndex !== 0 || attributedInput(entry, id, row.title) === undefined);
    const message = visible ? entry.model?.[partIndex] : undefined;
    const part = message && (message.role === "user" || message.role === "toolResult") &&
      Array.isArray(message.content) ? message.content[index] : undefined;
    if (part?.type !== "image") throw new AppError("not_found", "Image not found");
    const bytes = Buffer.from(part.data, "base64");
    const contentType = detectImageContentType(bytes);
    if (!contentType || contentType !== part.mimeType || bytes.length > P.MAX_SESSION_IMAGE_BYTES) {
      throw new AppError("not_found", "Unsupported transcript image");
    }
    return { bytes, contentType };
  }
  async getCompactionSummary(id: string, markerId: string): Promise<P.CompactionSummary> {
    this.host.require(id);
    const { entry, index } = await transcriptEntry(await this.options.native.conversation(id), markerId);
    if (index !== 0 || (entry?.kind !== "pi.compaction" && entry?.kind !== "promi.legacy-compaction")) {
      throw new AppError("not_found", "Compaction not found");
    }
    const message = entry.model?.find(m => m.role === "user");
    if (!message) throw new Error("Compaction summary missing");
    const summary = typeof message.content === "string" ? message.content : message.content.filter(b => b.type === "text").map(b => b.text).join("\n");
    return { id: markerId, summary, timestamp: message.timestamp };
  }
}

function legacyTrajectory(row: StoredSession, frozen: FrozenLegacy): P.SessionTrajectory {
  const byId = new Map(frozen.entries.map(e => [e.id, e])), path = []; let leaf = frozen.selected;
  while (leaf !== null) { const e = byId.get(leaf); if (!e) throw new Error("Broken legacy branch"); path.push(e); leaf = e.parentId; }
  const items: P.SessionHistoryItem[] = [];
  for (const entry of path.reverse()) {
    if (entry.type !== "message") continue; const m = entry.message, base = { id: `legacy-${entry.id}`, timestamp: m.timestamp };
    if (m.role === "user") items.push(P.sessionHistoryItemSchema.parse({ ...base, role: "user", content: typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content }));
    else if (m.role === "assistant") items.push(P.sessionHistoryItemSchema.parse({ ...base, role: "assistant", content: m.content.map(b => b.type === "toolCall" ? { type: "toolCall", toolCallId: b.id, toolName: b.name, input: b.arguments, ...toolUsageHint(b) } : b.type === "thinking" ? { type: "thinking", thinking: b.thinking, ...(b.redacted ? { redacted: true } : {}) } : { type: "text", text: b.text }), model: { provider: m.provider, id: m.model }, status: m.stopReason === "error" ? "error" : m.stopReason === "aborted" ? "aborted" : "complete", stopReason: ["stop", "length", "toolUse", "error", "aborted"].includes(m.stopReason) ? m.stopReason : "aborted" }));
    else if (m.role === "toolResult") items.push(P.sessionHistoryItemSchema.parse({ ...base, role: "tool", toolCallId: m.toolCallId, toolName: m.toolName, input: {}, content: m.content, isError: m.isError, status: m.isError ? "error" : "complete", ...(m.details === undefined ? {} : { details: m.details }) }));
    else if (m.role === "custom" && m.customType === "promi.notification" && m.details && typeof m.details === "object" && !Array.isArray(m.details)) items.push(P.sessionHistoryItemSchema.parse({ ...base, role: "notification", ...m.details, content: "" }));
  }
  return { sessionId: row.id, title: row.title, updatedAt: row.updatedAt, revision: frozen.hash, items: items.slice(-160) };
}

/** Only project human-facing user hits, after matching. A hidden metadata term may precede the visible hit. */
export function searchSnippet(item: { role: string; text: string }, terms: readonly string[], agentContext = false): string {
  if (agentContext || item.role !== "user") return snippetAround(item.text, terms[0] ?? "");
  const preview = P.messagePreview(item.text, { search: true });
  const lower = preview.toLocaleLowerCase();
  return snippetAround(preview, terms.find(term => lower.includes(term)) ?? "");
}

/** At most 240 characters around the first occurrence of term, so the hit is visible. */
export function snippetAround(text: string, term: string): string {
  const at = Math.max(0, text.toLocaleLowerCase().indexOf(term));
  const start = Math.max(0, at - 80), slice = text.slice(start, start + 238);
  return (start > 0 ? "…" : "") + slice + (start + 238 < text.length ? "…" : "");
}
