/** Strict offline DATA reader. SQLite is a disposable index, NEVER conversation truth.
 * The native importer owns archive bytes, mappings, forks, context edits and sealing.
 */
import { createHash } from "node:crypto";
import { constants, fstatSync, readSync, closeSync, openSync, type Stats } from "node:fs";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { TextDecoder } from "node:util";
import type { Context } from "@earendil-works/chord/context";
import type { ConversationId, Harness } from "@earendil-works/pi-durable";
import {
  header, record, legacyContribution, importPreparedLegacyBatch,
  type LegacyEntry, type LegacySourceIdentity, type PreparedLegacy, type Repair,
} from "./history";

import { parsePromiBrowserDataRecord, promiBrowserCustomData, PROMI_BROWSER_DATA_CODEC, type PromiBrowserDataCodec } from "./history-browser-data";

export const MAX_INDEXED_SOURCE_BYTES = 512 * 1024 * 1024;
export const MAX_INDEXED_RECORD_BYTES = 4 * 1024 * 1024;
export const MAX_INDEXED_JSON_DEPTH = 64;
export const MAX_INDEXED_RECORDS = 2_000_000;
const PAGE = 48 * 1024;
type Edit = Extract<LegacyEntry, { type: "context_edit" }>;
type Compact = Extract<LegacyEntry, { type: "compaction" }>;
type Row = { n: number; id: string; parent: number | null; start: number; size: number; type: string; target: string | null };
type Options = {
  selected?: string | null; signal?: AbortSignal;
  /** Product-specific DATA refusal, before ANY native mutation. */
  validate?: (entry: LegacyEntry) => void;
  validateEdit?: (target: LegacyEntry, edit: Edit) => void;
};
function same(a: Stats, b: Stats) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}
/** Bound recursion BEFORE JSON.parse/Zod. Braces inside strings do not count. */
export function parseIndexedJSON(bytes: Buffer): unknown {
  if (bytes.length > MAX_INDEXED_RECORD_BYTES) throw new Error("Indexed record byte limit");
  let depth = 0, quoted = false, escape = false;
  for (const c of bytes) {
    if (quoted) { if (escape) escape = false; else if (c === 92) escape = true; else if (c === 34) quoted = false; }
    else if (c === 34) quoted = true;
    else if (c === 123 || c === 91) { if (++depth > MAX_INDEXED_JSON_DEPTH) throw new Error("Indexed JSON depth limit"); }
    else if (c === 125 || c === 93) depth--;
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

export class IndexedLegacy implements PreparedLegacy {
  readonly hash: string;
  readonly cwd: string;
  readonly selected: string | null;
  readonly bytes: PreparedLegacy["bytes"];
  readonly entries: PreparedLegacy["entries"];
  private closed = false;
  private constructor(
    private readonly directory: string, private readonly db: DatabaseSync,
    private readonly fd: number, private readonly source: string, private readonly stamp: Stats,
    private readonly rawStamp: Stats, hash: string, cwd: string, count: number, selected: string | null,
    readonly codec?: PromiBrowserDataCodec,
  ) {
    this.hash = hash; this.cwd = cwd; this.selected = selected;
    this.bytes = { length: stamp.size, subarray: (start, end) => this.read(start, end - start) };
    this.entries = { length: count, at: n => this.getN(n)?.entry, findId: id => this.getId(id)?.entry };
  }
  /** Holds only a fixed line buffer, two I/O pages and SQLite's bounded page cache.
   * Scratch is private and disposable; reopen/rebuild after process loss, using the
   * durable native hash/offset/next checkpoint, never a second recovery authority.
   */
  static async open(source: string, options: Options = {}): Promise<IndexedLegacy> {
    return this.openWithCodec(source, options);
  }
  /** Explicit <=64MiB historical browser DATA reader. Generic open remains strict. */
  static async openPromiBrowserData(source: string, options: Options & { validate: (entry: LegacyEntry) => void }): Promise<IndexedLegacy> {
    if (!options?.validate) throw new Error("Product browser DATA validator required");
    return this.openWithCodec(source, options, PROMI_BROWSER_DATA_CODEC);
  }
  /** Separate explicit recovery mode. Browser DATA and gaps cannot be combined. */
  static async openHistoricalGaps(source: string, choice: "preserve-absent-message-parents-read-only", options: Options = {}): Promise<IndexedLegacy> {
    if (choice !== "preserve-absent-message-parents-read-only") throw new Error("Explicit historical gap choice required");
    return this.openWithCodec(source, options, undefined, true);
  }
  readonly historicalGaps: { child: string; missingParent: string }[] = [];
  private static async openWithCodec(source: string, options: Options, codec?: PromiBrowserDataCodec, recover = false): Promise<IndexedLegacy> {
    if (recover && codec !== undefined) throw new Error("Mutually exclusive history modes");
    const gaps: { child: string; missingParent: string }[] = [];
    let headerId: string | undefined;
    const directory = await mkdtemp(join(tmpdir(), "promi-history-index-"));
    let db: DatabaseSync | undefined, fd: number | undefined;
    let input: Awaited<ReturnType<typeof open>> | undefined;
    try {
      input = await open(source, constants.O_RDONLY | (process.platform === "win32" ? 0 : constants.O_NONBLOCK));
      const stamp = await input.stat();
      if (!stamp.isFile() || stamp.size < 1 || stamp.size > (codec ? 64 * 1024 * 1024 : MAX_INDEXED_SOURCE_BYTES)) throw new Error("Indexed source regular-file/size limit");
      const raw = join(directory, "source.jsonl");
      const output = await open(raw, "wx", 0o600);
      const digest = createHash("sha256"); let total = 0;
      try {
        const page = Buffer.alloc(PAGE);
        for (;;) {
          options.signal?.throwIfAborted();
          const { bytesRead } = await input.read(page);
          if (!bytesRead) break;
          total += bytesRead;
          if (total > stamp.size) throw new Error("Indexed source grew");
          digest.update(page.subarray(0, bytesRead));
          let written = 0;
          while (written < bytesRead) written += (await output.write(page, written, bytesRead - written)).bytesWritten;
        }
        await output.sync();
      } finally { await output.close(); }
      if (total !== stamp.size || !same(stamp, await input.stat())) throw new Error("Indexed source changed during freeze");
      const hash = digest.digest("hex");
      db = new DatabaseSync(join(directory, "index.sqlite"));
      db.exec(`PRAGMA journal_mode=OFF; PRAGMA cache_size=-2048; PRAGMA temp_store=FILE; PRAGMA mmap_size=0;
        CREATE TABLE records(n INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, parent INTEGER, start INTEGER NOT NULL, size INTEGER NOT NULL, type TEXT NOT NULL, target TEXT);
        CREATE INDEX targets ON records(target);
        CREATE TABLE path(n INTEGER PRIMARY KEY, depth INTEGER NOT NULL UNIQUE);
        CREATE TABLE repairs(k INTEGER PRIMARY KEY, n INTEGER NOT NULL, edit INTEGER, omit INTEGER NOT NULL);`);
      fd = openSync(raw, constants.O_RDONLY);
      const rawStamp = fstatSync(fd);
      // A single fixed-capacity line buffer, not readline's unbounded pending string.
      const line = Buffer.alloc(MAX_INDEXED_RECORD_BYTES), page = Buffer.alloc(PAGE);
      let used = 0, position = 0, start = 0, count = 0, cwd: string | undefined;
      const insert = db.prepare("INSERT INTO records VALUES(?,?,?,?,?,?,?)");
      const lookup = db.prepare("SELECT n FROM records WHERE id=?");
      const finish = () => {
        const value = line.subarray(0, used);
        if (value.toString("utf8").trim().length) {
          if (cwd === undefined) {
            const first = header.parse(parseIndexedJSON(value));
            if (recover && first.parentSession !== undefined) throw new Error("Historical gap recovery refuses parentSession");
            cwd = first.cwd; headerId = first.id;
          }
          else {
            if (count >= MAX_INDEXED_RECORDS) throw new Error("Indexed record count limit");
            const decoded = parseIndexedJSON(value);
            const entry = codec ? parsePromiBrowserDataRecord(decoded) : record.parse(decoded);
            const parent = entry.parentId === null ? null : lookup.get(entry.parentId)?.n;
            if (entry.parentId !== null && parent === undefined) {
              if (!recover) throw new Error("Orphan/forward parent");
              if (entry.type !== "message" || entry.parentId === headerId || gaps.length >= 4096) throw new Error("Unsupported historical gap shape");
              gaps.push({ child: entry.id, missingParent: entry.parentId });
            }
            insert.run(count++, entry.id, parent ?? null, start, used, entry.type, entry.type === "context_edit" ? entry.targetId : null);
          }
        }
        used = 0;
      };
      while (position < total) {
        options.signal?.throwIfAborted();
        const size = readSync(fd, page, 0, Math.min(PAGE, total - position), position);
        if (!size) throw new Error("Short indexed source");
        for (let i = 0; i < size; i++) {
          if (page[i] === 10) { finish(); start = position + i + 1; }
          else { if (used === line.length) throw new Error("Indexed record byte limit"); line[used++] = page[i]!; }
        }
        position += size;
        // Yield between pages: operator cancellation remains observable even on huge input.
        await new Promise<void>(resolve => setImmediate(resolve));
      }
      if (used) finish();
      if (cwd === undefined) throw new Error("Empty legacy source");
      for (const gap of gaps) if (lookup.get(gap.missingParent)) throw new Error("Forward parent is not a historical gap");
      if (recover && !gaps.length) throw new Error("No historical gaps; use the strict importer");
      const last = db.prepare("SELECT id FROM records ORDER BY n DESC LIMIT 1").get()?.id;
      const selected = options.selected === undefined ? (typeof last === "string" ? last : null) : options.selected;
      if (selected !== null && !lookup.get(selected)) throw new Error("Unknown selected legacy leaf");
      const result = new IndexedLegacy(directory, db, fd, source, stamp, rawStamp, hash, cwd, count, selected, codec);
      result.historicalGaps.push(...gaps);
      Object.freeze(result.historicalGaps);
      // All records on ALL branches validated before a single native commit.
      for (let n = 0; n < count; n++) {
        options.signal?.throwIfAborted();
        const { row, entry } = result.getN(n)!;
        result.validate(row, entry, options);
        options.validate?.(entry);
        if (n % 64 === 0) await new Promise<void>(resolve => setImmediate(resolve));
      }
      return result;
    } catch (error) {
      if (fd !== undefined) closeSync(fd);
      db?.close(); await rm(directory, { recursive: true, force: true }); throw error;
    } finally { await input?.close(); }
  }
  private read(start: number, size: number): Buffer {
    if (this.closed) throw new Error("Closed indexed source");
    if (!same(this.rawStamp, fstatSync(this.fd))) throw new Error("Frozen indexed descriptor changed");
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(size) || start < 0 || size < 0 || size > MAX_INDEXED_RECORD_BYTES || start + size > this.stamp.size) throw new Error("Invalid indexed read");
    const b = Buffer.alloc(size); let got = 0;
    while (got < size) { const n = readSync(this.fd, b, got, size - got, start + got); if (!n) throw new Error("Short indexed read"); got += n; }
    return b;
  }
  private rowN(n: number): Row | undefined { return this.db.prepare("SELECT * FROM records WHERE n=?").get(n) as Row | undefined; }
  private getN(n: number) {
    const row = this.rowN(n);
    if (!row) return undefined;
    const value = parseIndexedJSON(this.read(row.start, row.size));
    return { row, entry: this.codec ? parsePromiBrowserDataRecord(value) : record.parse(value) };
  }
  customData(entry: LegacyEntry) {
    if (!this.codec) return undefined;
    const row = this.db.prepare("SELECT * FROM records WHERE id=?").get(entry.id) as Row | undefined;
    if (!row) throw new Error("Missing indexed custom DATA");
    return promiBrowserCustomData(parseIndexedJSON(this.read(row.start, row.size)));
  }
  private getId(id: string) {
    const row = this.db.prepare("SELECT * FROM records WHERE id=?").get(id) as Row | undefined;
    return row && this.getN(row.n);
  }
  private ancestor(parent: number | null, id: string): boolean {
    while (parent !== null) { const row = this.rowN(parent)!; if (row.id === id) return true; parent = row.parent; }
    return false;
  }
  private validate(row: Row, entry: LegacyEntry, options: Options) {
    if (entry.type === "compaction" && entry.firstKeptEntryId !== entry.id && !this.ancestor(row.parent, entry.firstKeptEntryId)) throw new Error("Invalid compaction ancestor");
    if (entry.type === "context_edit") {
      const target = this.getId(entry.targetId)?.entry;
      if (!target || !this.ancestor(row.parent, entry.targetId)) throw new Error("Invalid edit ancestor");
      if (!(target.type === "custom_message" || (target.type === "message" && ["user", "assistant", "toolResult"].includes(target.message.role)))) throw new Error("Uneditable target");
      if (this.codec && (target.type === "custom_message" || (target.type === "message" && target.message.role === "custom"))) throw new Error("Browser custom-target edits unsupported");
      legacyContribution(target, entry); options.validateEdit?.(target, entry);
    }
    if (entry.type === "label" || entry.type === "branch_summary") {
      const target = this.getId(entry.type === "label" ? entry.targetId : entry.fromId);
      if (!target || target.row.n >= row.n) throw new Error("Unknown/forward label or branch origin");
    }
    if (entry.type === "message" && entry.message.role === "assistant") {
      const calls = entry.message.content.filter(p => p.type === "toolCall");
      if (new Set(calls.map(p => p.id)).size !== calls.length) throw new Error("Duplicate assistant tool call ID");
    }
    if (entry.type === "message" && entry.message.role === "toolResult") {
      const result = entry.message;
      let parent = row.parent, matched = false;
      while (parent !== null) {
        const previous = this.getN(parent)!; parent = previous.row.parent;
        if (previous.entry.type !== "message") continue;
        const m = previous.entry.message;
        if (m.role === "toolResult" && m.toolCallId === result.toolCallId) throw new Error("Duplicate tool result");
        if (m.role === "user") break;
        if (m.role === "assistant") { matched = m.content.some(p => p.type === "toolCall" && p.id === result.toolCallId && p.name === result.toolName); break; }
      }
      if (!matched) throw new Error("Unmatched tool result");
    }
  }
  repairs(entry: Compact): ReturnType<PreparedLegacy["repairs"]> {
    this.db.exec("DELETE FROM path; DELETE FROM repairs");
    let row = this.getId(entry.id)!.row, depth = 0;
    const pathInsert = this.db.prepare("INSERT INTO path VALUES(?,?)");
    for (;;) { pathInsert.run(row.n, depth++); if (row.parent === null) break; row = this.rowN(row.parent)!; }
    const kept = this.getId(entry.firstKeptEntryId)!.row;
    const keptDepth = Number(this.db.prepare("SELECT depth FROM path WHERE n=?").get(kept.n)?.depth);
    if (!Number.isSafeInteger(keptDepth)) throw new Error("Missing repair head");
    const insert = this.db.prepare("INSERT INTO repairs VALUES(?,?,?,?)");
    let count = 0;
    // Iterate index rows (no transcript payload), fetch at most one bounded record.
    for (const raw of this.db.prepare("SELECT r.* FROM path p JOIN records r ON r.n=p.n WHERE p.depth BETWEEN 1 AND ? ORDER BY p.depth DESC").iterate(keptDepth)) {
      const retained = raw as Row;
      const e = this.getN(retained.n)!.entry;
      const system = e.type === "message" && e.message.role === "system";
      const affected = this.db.prepare("SELECT 1 FROM records r JOIN path p ON r.n=p.n WHERE r.type='context_edit' AND r.target=? LIMIT 1").get(e.id);
      if (!system && !affected) continue;
      const edit = this.db.prepare("SELECT r.n FROM records r JOIN path p ON r.n=p.n WHERE r.type='context_edit' AND r.target=? AND p.depth BETWEEN 1 AND ? ORDER BY p.depth LIMIT 1").get(e.id, keptDepth);
      insert.run(count++, retained.n, edit?.n ?? null, system ? 1 : 0);
    }
    return { length: count, slice: (start, end) => {
      if (end - start > 128 || start < 0) throw new Error("Unbounded repair page");
      const result: Repair[] = [];
      for (const r of this.db.prepare("SELECT * FROM repairs WHERE k>=? AND k<? ORDER BY k").iterate(start, end)) {
        const target = this.getN(Number(r.n))!.entry;
        result.push({ legacyId: target.id, model: r.omit ? [] : legacyContribution(target, r.edit === null ? undefined : this.getN(Number(r.edit))!.entry as Edit) });
      }
      return result;
    } };
  }
  private async verify(context: Context) {
    if (this.closed) throw new Error("Closed indexed source");
    // Rehash both descriptor source and private frozen DATA, not a path/stat-only trust.
    const source = await open(this.source, constants.O_RDONLY | (process.platform === "win32" ? 0 : constants.O_NONBLOCK));
    try {
      if (!same(this.stamp, await source.stat()) || !same(this.rawStamp, fstatSync(this.fd))) throw new Error("Indexed descriptor changed");
      const a = createHash("sha256"), b = createHash("sha256"), page = Buffer.alloc(PAGE);
      let offset = 0;
      while (offset < this.stamp.size) {
        context.abortSignal?.throwIfAborted();
        const n = Math.min(PAGE, this.stamp.size - offset);
        let got = 0;
        while (got < n) { const r = await source.read(page, got, n - got, offset + got); if (!r.bytesRead) throw new Error("Short source verification"); got += r.bytesRead; }
        a.update(page.subarray(0,n)); b.update(this.read(offset,n)); offset += n;
      }
      if (!same(this.stamp, await source.stat()) || a.digest("hex") !== this.hash || b.digest("hex") !== this.hash) throw new Error("Indexed source hash changed");
    } finally { await source.close(); }
  }
  async importBatch(harness: Harness, target: ConversationId, context: Context, options: { batchSize?: number; expected?: LegacySourceIdentity; beforeCommit?: () => void } = {}) {
    await this.verify(context); context.abortSignal?.throwIfAborted();
    return importPreparedLegacyBatch(harness, target, this, context, options);
  }
  async close() {
    if (this.closed) return;
    this.closed = true; closeSync(this.fd); this.db.close(); await rm(this.directory, { recursive: true, force: true });
  }
}
