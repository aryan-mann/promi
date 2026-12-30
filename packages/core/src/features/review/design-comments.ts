import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, unlinkSync } from "node:fs";
import { basename, join } from "node:path";
import { z } from "zod";
import { openPrivateSqliteDatabase } from "@promi/runtime/node";
import {
  designDiscussionSchema, designPickSchema,
  type CanvasFileContent, type DesignCommentsInput, type DesignCommentsResult, type DiscussionChange,
} from "@promi/protocol";
import { readSettingsJson, writeSettingsFileDurably } from "../../core/config/settings-file.js";

// Store the opening comment only once. Outdated is relative to each viewer's
// preview, so two windows can disagree without writing to the same record.
const storedThread = designDiscussionSchema.omit({ outdated: true }).extend({
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  anchor: designPickSchema.omit({ comment: true }),
}).refine(t => t.messages[0]?.author === "user");
const documentSchema = z.strictObject({
  version: z.literal(1), path: z.string(), threads: z.array(storedThread),
}).refine(d => new Set(d.threads.map(t => t.id)).size === d.threads.length);
type Thread = z.infer<typeof storedThread>;

function privateDirectory(path: string, create: boolean) {
  if (create) {
    try { mkdirSync(path, { mode: 0o700 }); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
  }
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077)) {
    throw new Error("Design comments require a private directory.");
  }
  return true;
}

// Earlier trial builds had a single profile database. Never create or modify
// it. Copy only this authorized design's history if no JSON file exists yet.
function importTrial(database: string, path: string): Thread[] {
  const db = openPrivateSqliteDatabase(database, { readOnly: true, timeout: 1000 });
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN");
    const messages = db.prepare("SELECT author, body, created_at AS createdAt FROM design_messages WHERE thread_id=? ORDER BY seq");
    return db.prepare("SELECT id, revision, anchor, resolved FROM design_threads WHERE path=? ORDER BY created_at, id")
      .all(path).map(row => storedThread.parse({
        id: row.id, revision: row.revision, anchor: JSON.parse(String(row.anchor)),
        resolved: row.resolved === 1, messages: messages.all(String(row.id)),
      }));
  } finally { db.close(); }
}

function apply(threads: Thread[], revision: string, change: DiscussionChange) {
  const createdAt = Date.now();
  if (change.type === "create") {
    const { comment: body, ...anchor } = change.anchor;
    threads.push({ id: randomUUID(), revision, anchor, resolved: false, messages: [{ author: "user", body, createdAt }] });
    return;
  }
  const thread = threads.find(t => t.id === change.id);
  if (!thread) throw new Error("Discussion not found for this design.");
  if (change.type === "resolve") thread.resolved = change.resolved;
  else {
    if (thread.resolved) throw new Error("Reopen this discussion before replying.");
    thread.messages.push({ author: "user", body: change.body, createdAt });
  }
}

export class DesignComments {
  constructor(private readonly stateDir: string) {}

  /** The service re-authorizes the canonical design file on every request. */
  access(file: CanvasFileContent, input: DesignCommentsInput): DesignCommentsResult {
    if (file.kind !== "text" || !/\.artifact\.tsx$/i.test(file.path) || file.truncated || file.content.length > 32768) {
      throw new Error("Open a complete .artifact.tsx file to review it.");
    }
    const { path, revision } = file;
    if (input.change && revision !== input.revision) throw new Error("The file changed on disk. Refresh before commenting.");
    const preview = input.previewRevision ?? input.revision;
    const root = join(this.stateDir, "design-reviews");
    const folder = join(root, createHash("sha256").update(path).digest("hex"));
    const stem = basename(path).replace(/\.artifact\.tsx$/i, "");
    const name = stem && Buffer.byteLength(stem) <= 180 && !/\p{Cc}/u.test(stem) ? stem : "Design";
    const commentsFile = join(folder, name + ".comments.json");
    const legacy = join(this.stateDir, "design-reviews.sqlite");
    const empty = { commentsFile, threads: [] };
    if (!privateDirectory(this.stateDir, false)) throw new Error("Design comments are unavailable.");
    const available = privateDirectory(root, false) && privateDirectory(folder, false);
    const migrate = (!available || !existsSync(commentsFile)) && existsSync(legacy);
    const writing = !!input.change || migrate;
    if (!available) {
      if (!writing) return empty;
      privateDirectory(root, true);
      privateDirectory(folder, true);
    }

    // Assistant edits use this same exclusive lock across read/modify/rename.
    const lock = commentsFile + ".lock";
    if (writing) {
      try { closeSync(openSync(lock, "wx", 0o600)); }
      catch { throw new Error("Comments are being updated. Try again in a moment."); }
    }
    try {
      const data = readSettingsJson(commentsFile);
      let threads: Thread[];
      if (data.kind === "missing") threads = migrate ? importTrial(legacy, path) : [];
      else {
        const parsed = data.kind === "parsed" && documentSchema.safeParse(data.value);
        if (!parsed || !parsed.success || parsed.data.path !== path) {
          throw new Error("The comments file is invalid or belongs to a different design. It was left untouched.");
        }
        threads = parsed.data.threads;
      }
      if (input.change) apply(threads, preview, input.change);
      if (input.change || (data.kind === "missing" && threads.length)) {
        const contents = JSON.stringify({ version: 1, path, threads }, null, 2) + "\n";
        if (Buffer.byteLength(contents) > 4 * 1024 * 1024) throw new Error("The comments file is full (4 MB).");
        writeSettingsFileDurably(commentsFile, contents);
      }
      return { commentsFile, threads: threads.map(({ revision: at, anchor, ...thread }) => ({
        ...thread, anchor: { ...anchor, comment: thread.messages[0]!.body },
        outdated: at !== preview || revision !== input.revision,
      })) };
    } finally { if (writing) unlinkSync(lock); }
  }
}
