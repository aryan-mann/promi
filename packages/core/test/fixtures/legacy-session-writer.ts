// Writes old Pi session JSONL (format version 3) the way Pi's own SessionManager did, so tests of
// the history readers can build carried-over transcripts without depending on the old SDK.
import { randomUUID } from "node:crypto";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

type Entry = { type: string; id: string; parentId: string | null; timestamp: string; [key: string]: unknown };
type Message = { readonly role: string };

export class LegacySessionWriter {
  private readonly entries: Array<Record<string, unknown>> = [];
  private readonly byId = new Map<string, Entry>();
  private leafId: string | null = null;
  private flushed = false;
  private readonly file: string;

  static create(cwd: string, sessionDir: string, options: { id?: string } = {}): LegacySessionWriter {
    return new LegacySessionWriter(cwd, sessionDir, options.id ?? randomUUID());
  }

  private constructor(cwd: string, sessionDir: string, readonly sessionId: string) {
    if (!existsSync(sessionDir)) mkdirSync(sessionDir, { recursive: true });
    const timestamp = new Date().toISOString();
    this.entries.push({ type: "session", version: 3, id: sessionId, timestamp, cwd: resolve(cwd) });
    this.file = join(sessionDir, `${timestamp.replace(/[:.]/g, "-")}_${sessionId}.jsonl`);
  }

  getSessionFile(): string | undefined { return this.flushed ? this.file : undefined; }

  appendMessage<M extends Message>(message: M): string { return this.append({ type: "message", message }); }

  appendCustomEntry(customType: string, data: unknown): string { return this.append({ type: "custom", customType, data }); }

  appendCompaction(summary: string, firstKeptEntryId?: string, tokensBefore?: number): string {
    const id = this.newId();
    return this.append({ type: "compaction", summary, firstKeptEntryId: firstKeptEntryId ?? id, tokensBefore }, id);
  }

  appendContextEdit(targetId: string, replacement: { content: unknown } | null): string {
    const target = this.byId.get(targetId);
    if (!target) throw new Error(`Entry ${targetId} not found`);
    const role = target.type === "message" ? (target.message as Message).role : "custom";
    const normalized = replacement && (role === "assistant" || role === "toolResult") && typeof replacement.content === "string"
      ? { content: [{ type: "text", text: replacement.content }] } : replacement;
    return this.append({ type: "context_edit", targetId, replacement: normalized });
  }

  branch(fromId: string): void {
    if (!this.byId.has(fromId)) throw new Error(`Entry ${fromId} not found`);
    this.leafId = fromId;
  }

  private newId(): string {
    for (;;) { const id = randomUUID().slice(0, 8); if (!this.byId.has(id)) return id; }
  }

  private append(fields: Record<string, unknown>, id = this.newId()): string {
    const entry: Entry = { ...fields, type: String(fields.type), id, parentId: this.leafId, timestamp: new Date().toISOString() };
    this.entries.push(entry); this.byId.set(id, entry); this.leafId = id;
    // Like Pi, the file appears only once the session has a user or assistant message.
    if (!this.flushed) {
      const conversation = this.entries.some(e => e.type === "message" && ["user", "assistant"].includes((e.message as Message).role));
      if (!conversation) return id;
      const fd = openSync(this.file, "wx");
      try { for (const e of this.entries) writeFileSync(fd, `${JSON.stringify(e)}\n`); } finally { closeSync(fd); }
      this.flushed = true;
    } else appendFileSync(this.file, `${JSON.stringify(entry)}\n`);
    return id;
  }
}
