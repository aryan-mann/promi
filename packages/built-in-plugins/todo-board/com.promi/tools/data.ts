import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, unlinkSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// DATA-only module: no extension registration, ambient profile discovery, or Coding Agent.
import { Check } from "typebox/value";
import { Type, type Static, type TSchema } from "typebox";

/** Colors a section can use; the page maps each name to a theme color. */
export const COLORS = ["blue", "amber", "green", "red", "purple", "teal", "pink", "gray"] as const;
type Color = (typeof COLORS)[number];
const MAX_SECTIONS = 24;
/** Cards without a section are in the built-in Backlog, shown to tools and the page as section 0. */
export const BACKLOG = "Backlog";
const BACKLOG_NAMES = ["backlog", "0", "none", "no section"];
/** Status: todo (no mark), doing (started_at set) or done (archived_at set, off the ranked list). */
export const STATUSES = ["todo", "doing", "done"] as const;
type Status = (typeof STATUSES)[number];
// Section titles that schema 5 turned into statuses. Names stay inline in the SQL below.
const sqlList = (names: readonly string[]) => names.map((name) => `'${name}'`).join(", ");
const DONE_TITLES = ["done", "finished", "shipped", "complete", "completed"];
const TODO_TITLES = ["todo", "to do", "backlog", "inbox"];
const DOING_TITLES = ["doing", "in progress", "wip"];

/**
 * Resolve a board in an explicitly supplied model-visible state directory. Promi supplies this
 * through public `promi:host-info`; tests can supply a scratch directory without changing HOME.
 * This pure helper neither allocates a database nor reads process-global profile configuration.
 */
export function databasePath(stateDir: string): string {
  if (typeof stateDir !== "string" || !isAbsolute(stateDir) || stateDir.includes("\0")) {
    throw new Error("The Todo board needs an absolute state directory");
  }
  return join(stateDir, "todo.sqlite");
}

/** Reserve an empty file privately before SQLite writes it; tighten older files on first use. */
function ensurePrivateFile(file: string): boolean {
  let created = false;
  try {
    const descriptor = openSync(file, "wx", 0o600);
    closeSync(descriptor);
    created = true;
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
  }
  tightenPrivateFile(file);
  return created;
}

function tightenPrivateFile(file: string): void {
  // Permission hardening must never follow a redirected database or backup to another file.
  if (!lstatSync(file).isFile()) throw new Error(`The Todo board needs a regular file: ${file}`);
  chmodSync(file, 0o600);
}

/** Schema versions, applied in order. Version 1 had four fixed sections stored as a `status` text. */
const MIGRATIONS: string[] = [
  `CREATE TABLE IF NOT EXISTS cards (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
     notes TEXT NOT NULL DEFAULT '' CHECK (length(notes) <= 4000),
     status TEXT NOT NULL CHECK (status IN ('todo', 'doing', 'done', 'blocked')),
     position INTEGER NOT NULL,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );
   CREATE INDEX IF NOT EXISTS cards_by_column ON cards (status, position);`,
  `CREATE TABLE sections (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     title TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (length(title) BETWEEN 1 AND 60),
     color TEXT NOT NULL DEFAULT 'gray',
     position INTEGER NOT NULL,
     collapsed INTEGER NOT NULL DEFAULT 0 CHECK (collapsed IN (0, 1)),
     created_at TEXT NOT NULL
   );
   INSERT INTO sections (id, title, color, position, created_at) VALUES
     (1, 'Todo', 'blue', 0, strftime('%Y-%m-%dT%H:%M:%fZ')),
     (2, 'Doing', 'amber', 1, strftime('%Y-%m-%dT%H:%M:%fZ')),
     (3, 'Done', 'green', 2, strftime('%Y-%m-%dT%H:%M:%fZ')),
     (4, 'Blocked', 'red', 3, strftime('%Y-%m-%dT%H:%M:%fZ'));
   CREATE TABLE cards_v2 (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     section_id INTEGER NOT NULL REFERENCES sections (id),
     title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
     notes TEXT NOT NULL DEFAULT '' CHECK (length(notes) <= 4000),
     position INTEGER NOT NULL,
     archived_at TEXT,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );
   INSERT INTO cards_v2 (id, section_id, title, notes, position, archived_at, created_at, updated_at)
     SELECT id, CASE status WHEN 'todo' THEN 1 WHEN 'doing' THEN 2 WHEN 'done' THEN 3 ELSE 4 END,
            title, notes, position, NULL, created_at, updated_at FROM cards;
   DROP TABLE cards;
   ALTER TABLE cards_v2 RENAME TO cards;
   CREATE INDEX cards_by_section ON cards (section_id, archived_at, position);`,
  // Version 3: connections, a JSON array of {kind:"text",text} | {kind:"uri",uri,title?} | {kind:"file",path}.
  `ALTER TABLE cards ADD COLUMN connections TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(connections) AND json_type(connections) = 'array');`,
  // Version 4: one ranked list across sections. rank is 1-based and dense among active cards; NULL means
  // unranked (the inbox). collapsed used to fold a column and now hides a section's cards, so it is
  // reset: finished and ongoing sections start hidden and every other section starts shown. Existing
  // cards are ranked in the order the old columns showed them, with the hidden sections last.
  `ALTER TABLE cards ADD COLUMN rank INTEGER CHECK (rank IS NULL OR rank >= 1);
   UPDATE cards SET rank = (
     SELECT ordered.value FROM (
       SELECT cards_in_order.id, ROW_NUMBER() OVER (ORDER BY lower(sections.title) IN ('done', 'finished', 'shipped', 'complete', 'completed', 'ongoing'),
         sections.position, cards_in_order.position, cards_in_order.id) AS value
       FROM cards AS cards_in_order JOIN sections ON sections.id = cards_in_order.section_id
       WHERE cards_in_order.archived_at IS NULL
     ) AS ordered WHERE ordered.id = cards.id)
   WHERE archived_at IS NULL;
   UPDATE sections SET collapsed = lower(title) IN ('done', 'finished', 'shipped', 'complete', 'completed', 'ongoing');
   CREATE INDEX cards_by_rank ON cards (archived_at, rank);`,
  // Version 5: a section is optional (NULL = the built-in Backlog) and status is its own field: done is
  // archived_at, in progress is started_at. The Todo, Doing and Done sections become those statuses and
  // are removed; done cards leave the ranked list. The id counter is carried over so ids are never reused.
  `CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
   INSERT INTO settings (key, value) VALUES ('backlog_hidden', '0');
   CREATE TABLE cards_v5 (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     section_id INTEGER REFERENCES sections (id),
     title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
     notes TEXT NOT NULL DEFAULT '' CHECK (length(notes) <= 4000),
     position INTEGER NOT NULL,
     started_at TEXT,
     archived_at TEXT,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     connections TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(connections) AND json_type(connections) = 'array'),
     rank INTEGER CHECK (rank IS NULL OR rank >= 1)
   );
   INSERT INTO cards_v5 (id, section_id, title, notes, position, started_at, archived_at, created_at, updated_at, connections, rank)
     SELECT cards.id,
       CASE WHEN lower(sections.title) IN (${sqlList([...DONE_TITLES, ...TODO_TITLES, ...DOING_TITLES])}) THEN NULL ELSE cards.section_id END,
       cards.title, cards.notes, cards.position,
       CASE WHEN cards.archived_at IS NULL AND lower(sections.title) IN (${sqlList(DOING_TITLES)}) THEN cards.updated_at END,
       CASE WHEN cards.archived_at IS NOT NULL THEN cards.archived_at WHEN lower(sections.title) IN (${sqlList(DONE_TITLES)}) THEN cards.updated_at END,
       cards.created_at, cards.updated_at, cards.connections,
       CASE WHEN cards.archived_at IS NULL AND lower(sections.title) NOT IN (${sqlList(DONE_TITLES)}) THEN cards.rank END
     FROM cards LEFT JOIN sections ON sections.id = cards.section_id;
   DELETE FROM sqlite_sequence WHERE name = 'cards_v5';
   INSERT INTO sqlite_sequence (name, seq)
     SELECT 'cards_v5', MAX(IFNULL((SELECT seq FROM sqlite_sequence WHERE name = 'cards'), 0), IFNULL((SELECT MAX(id) FROM cards_v5), 0));
   DROP TABLE cards;
   ALTER TABLE cards_v5 RENAME TO cards;
   DELETE FROM sections WHERE lower(title) IN (${sqlList([...DONE_TITLES, ...TODO_TITLES, ...DOING_TITLES])});
   UPDATE cards SET rank = (
     SELECT ordered.value FROM (SELECT id, ROW_NUMBER() OVER (ORDER BY rank, id) AS value FROM cards WHERE archived_at IS NULL AND rank IS NOT NULL) AS ordered
     WHERE ordered.id = cards.id)
   WHERE archived_at IS NULL AND rank IS NOT NULL;
   CREATE INDEX cards_by_section ON cards (section_id, archived_at, position);
   CREATE INDEX cards_by_rank ON cards (archived_at, rank);`,
];
const SCHEMA_VERSION = MIGRATIONS.length;

function open(file: string): DatabaseSync {
  mkdirSync(dirname(file), { recursive: true });
  ensurePrivateFile(file);
  const db = new DatabaseSync(file);
  try {
    // Rollback journaling: no long-lived WAL sidecars for an externally writable store.
    db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = DELETE; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON;");
    const version = Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
    if (version > SCHEMA_VERSION) {
      throw new Error(`todo.sqlite was written by a newer Todo board (schema ${version}); update the plugin`);
    }
    // Also tighten backups left by older releases, without changing their contents.
    for (let old = 1; old < SCHEMA_VERSION; old += 1) {
      const backup = `${file}.v${old}-backup`;
      if (existsSync(backup)) tightenPrivateFile(backup);
    }
    // Keep a logical copy before upgrading. VACUUM INTO accepts an existing empty file, allowing
    // private permissions from the first byte without changing the process-wide umask.
    if (version > 0 && version < SCHEMA_VERSION) {
      const backup = `${file}.v${version}-backup`;
      let created = false;
      try {
        created = ensurePrivateFile(backup);
        if (created) db.exec(`VACUUM INTO '${backup.replaceAll("'", "''")}'`);
      } catch (error) {
        // Only remove the empty/partial file reserved by this call, never an earlier backup.
        if (created) unlinkSync(backup);
        throw new Error(`Could not back up todo.sqlite before upgrading it: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    for (let next = version; next < SCHEMA_VERSION; next += 1) {
      db.exec("BEGIN IMMEDIATE");
      try {
        // Another chat may have migrated while this one waited for the lock.
        const current = Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
        if (current <= next) {
          db.exec(MIGRATIONS[next]!);
          db.exec(`PRAGMA user_version = ${next + 1}`);
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function withDatabase<T>(file: string, mode: "read" | "write", work: (db: DatabaseSync) => T): T {
  const db = open(file);
  try {
    if (mode === "read") return work(db);
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = work(db);
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } finally {
    db.close();
  }
}

// ---- Rows ---------------------------------------------------------------------------------------

interface SectionRow { id: number; title: string; color: string; position: number; collapsed: number }
interface CardRow { id: number; section_id: number | null; title: string; notes: string; position: number; started_at: string | null; archived_at: string | null; created_at: string; updated_at: string; connections: string; rank: number | null }

export type Connection = { kind: "text"; text: string } | { kind: "uri"; uri: string; title?: string } | { kind: "file"; path: string } | { kind: "chat"; chatId: string };
const MAX_CONNECTIONS = 50;
const URI = /^[A-Za-z][A-Za-z0-9+.-]*:\S+$/;
const CHAT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;

/** Keep only well-formed connections, trimmed; the table can also be written with SQL. */
function cleanConnection(value: unknown): Connection | undefined {
  if (!value || typeof value !== "object") return undefined;
  const item = value as Record<string, unknown>;
  const text = (key: string) => (typeof item[key] === "string" ? (item[key] as string).trim() : "");
  if (item.kind === "text" && text("text")) return { kind: "text", text: text("text").slice(0, 2000) };
  if (item.kind === "uri" && URI.test(text("uri"))) return text("title") ? { kind: "uri", uri: text("uri"), title: text("title").slice(0, 200) } : { kind: "uri", uri: text("uri") };
  if (item.kind === "file" && text("path").startsWith("/")) return { kind: "file", path: text("path") };
  if (item.kind === "chat" && CHAT_ID.test(text("chatId"))) return { kind: "chat", chatId: text("chatId") };
  return undefined;
}

function readConnections(json: string): Connection[] {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? parsed.map(cleanConnection).filter((item): item is Connection => item !== undefined) : [];
  } catch {
    return [];
  }
}

function writeConnections(items: readonly unknown[]): string {
  const chats = new Set<string>();
  const clean = items.map((item, index) => {
    const value = cleanConnection(item);
    if (!value) throw new Error(`Connection ${index + 1} is not valid: use {kind:"text",text}, {kind:"uri",uri,title?} with a scheme such as https:, {kind:"file",path} with an absolute path, or {kind:"chat",chatId}`);
    return value;
  }).filter((value) => {
    // A chat is linked once.
    if (value.kind !== "chat") return true;
    if (chats.has(value.chatId)) return false;
    chats.add(value.chatId);
    return true;
  });
  if (clean.length > MAX_CONNECTIONS) throw new Error(`A card can have at most ${MAX_CONNECTIONS} connections`);
  return JSON.stringify(clean);
}

const section = (row: SectionRow) => ({
  id: Number(row.id), title: row.title, color: (COLORS as readonly string[]).includes(row.color) ? row.color as Color : "gray",
  position: Number(row.position), collapsed: Boolean(row.collapsed), backlog: false,
});
const card = (row: CardRow) => ({
  id: Number(row.id), section: row.section_id === null ? 0 : Number(row.section_id), title: row.title, notes: row.notes, position: Number(row.position),
  status: (row.archived_at !== null ? "done" : row.started_at !== null ? "doing" : "todo") as Status,
  ...(row.started_at !== null && row.archived_at === null ? { startedAt: row.started_at } : {}),
  archived: row.archived_at !== null, archivedAt: row.archived_at ?? undefined, createdAt: row.created_at, updatedAt: row.updated_at,
  connections: readConnections(row.connections),
  ...(row.rank === null || row.archived_at !== null ? {} : { rank: Number(row.rank) }),
});
type Section = ReturnType<typeof section>;
type Card = ReturnType<typeof card>;

const setting = (db: DatabaseSync, key: string) => (db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined)?.value;
/** The built-in Backlog: every card without a section. It can be hidden but not renamed or removed. */
const backlog = (db: DatabaseSync): Section => ({ id: 0, title: BACKLOG, color: "gray", position: -1, collapsed: setting(db, "backlog_hidden") === "1", backlog: true });
/** Sections stored in the table (not the Backlog). */
const ownSections = (db: DatabaseSync): Section[] =>
  (db.prepare("SELECT * FROM sections ORDER BY position, id").all() as unknown as SectionRow[]).map(section);
/** The Backlog first, then the board's own sections. */
const sections = (db: DatabaseSync): Section[] => [backlog(db), ...ownSections(db)];
const cards = (db: DatabaseSync): Card[] =>
  (db.prepare("SELECT cards.* FROM cards LEFT JOIN sections ON sections.id = cards.section_id ORDER BY sections.position IS NOT NULL, sections.position, cards.archived_at IS NOT NULL, cards.position, cards.id").all() as unknown as CardRow[]).map(card);
/** The value to store in cards.section_id for a section (NULL for the Backlog). */
const column = (target: Section) => (target.backlog ? null : target.id);

/** Active ranked card ids, best first. */
const rankedIds = (db: DatabaseSync): number[] =>
  (db.prepare("SELECT id FROM cards WHERE archived_at IS NULL AND rank IS NOT NULL ORDER BY rank, id").all() as Array<{ id: number }>).map((row) => Number(row.id));

function writeRanks(db: DatabaseSync, ids: readonly number[]): void {
  const update = db.prepare("UPDATE cards SET rank = ? WHERE id = ?");
  ids.forEach((id, index) => update.run(index + 1, id));
}

/**
 * After every change: archived cards have no rank, ranks are 1..n without gaps, and each section's
 * position follows the list (unranked cards first), so readers of the older per-section order agree.
 * The table can also be edited with SQL, so this repairs whatever it finds.
 */
function normalize(db: DatabaseSync): void {
  db.exec("UPDATE cards SET rank = NULL, started_at = NULL WHERE archived_at IS NOT NULL AND (rank IS NOT NULL OR started_at IS NOT NULL)");
  writeRanks(db, rankedIds(db));
  const update = db.prepare("UPDATE cards SET position = ? WHERE id = ?");
  const groups = [null, ...(db.prepare("SELECT id FROM sections").all() as Array<{ id: number }>).map((row) => Number(row.id))];
  for (const sectionId of groups) {
    (db.prepare("SELECT id FROM cards WHERE section_id IS ? AND archived_at IS NULL ORDER BY rank IS NOT NULL, rank, position, id").all(sectionId) as Array<{ id: number }>)
      .forEach((row, position) => update.run(position, row.id));
  }
}

function findCard(db: DatabaseSync, id: number): Card {
  const row = db.prepare("SELECT * FROM cards WHERE id = ?").get(id) as unknown as CardRow | undefined;
  if (!row) throw new Error(`There is no card ${id} on the board`);
  return card(row);
}

/** A section by title (any case) or by id; "Backlog" or 0 means no section. */
function findSection(db: DatabaseSync, ref: string | number): Section {
  const text = String(ref).trim();
  if (BACKLOG_NAMES.includes(text.toLowerCase())) return backlog(db);
  const row = (db.prepare("SELECT * FROM sections WHERE title = ? COLLATE NOCASE").get(text)
    ?? (/^\d+$/.test(text) ? db.prepare("SELECT * FROM sections WHERE id = ?").get(Number(text)) : undefined)) as unknown as SectionRow | undefined;
  if (!row) {
    const names = sections(db).map((item) => `${item.title} (${item.id})`).join(", ");
    throw new Error(`There is no section "${text}". Sections: ${names}`);
  }
  return section(row);
}

function uniqueTitle(db: DatabaseSync, title: string, except?: number): string {
  const clean = title.trim();
  if (!clean) throw new Error("A section needs a title");
  if (BACKLOG_NAMES.includes(clean.toLowerCase())) throw new Error(`"${clean}" is reserved: cards without a section are in the Backlog`);
  const clash = db.prepare("SELECT id FROM sections WHERE title = ? COLLATE NOCASE AND id != ?").get(clean, except ?? -1);
  if (clash) throw new Error(`There is already a section called "${clean}"`);
  return clean;
}

/** Number a section's active cards 0..n-1, optionally putting `id` at `index` (0-based, clamped). */
function place(db: DatabaseSync, sectionId: number | null, id?: number, index?: number): void {
  const ids = (db.prepare("SELECT id FROM cards WHERE section_id IS ? AND archived_at IS NULL AND id != ? ORDER BY position, id").all(sectionId, id ?? -1) as Array<{ id: number }>)
    .map((row) => Number(row.id));
  if (id !== undefined) ids.splice(index === undefined ? ids.length : Math.max(0, Math.min(index, ids.length)), 0, id);
  const update = db.prepare("UPDATE cards SET section_id = ?, position = ? WHERE id = ?");
  ids.forEach((cardId, position) => update.run(sectionId, position, cardId));
}

function placeSection(db: DatabaseSync, id?: number, index?: number): void {
  const ids = (db.prepare("SELECT id FROM sections WHERE id != ? ORDER BY position, id").all(id ?? -1) as Array<{ id: number }>).map((row) => Number(row.id));
  if (id !== undefined) ids.splice(index === undefined ? ids.length : Math.max(0, Math.min(index, ids.length)), 0, id);
  const update = db.prepare("UPDATE sections SET position = ? WHERE id = ?");
  ids.forEach((sectionId, position) => update.run(position, sectionId));
}

const now = () => new Date().toISOString();

/** Set a card's status. Done archives it (off the ranked list); leaving done brings it back unranked. */
function setStatus(db: DatabaseSync, item: Card, status: Status): void {
  if (item.status === status) return;
  const time = now();
  if (status === "done") db.prepare("UPDATE cards SET archived_at = ?, started_at = NULL, updated_at = ? WHERE id = ?").run(time, time, item.id);
  else db.prepare("UPDATE cards SET archived_at = NULL, started_at = ?, updated_at = ?, position = CASE WHEN archived_at IS NULL THEN position ELSE ? END WHERE id = ?")
    .run(status === "doing" ? item.startedAt ?? time : null, time, 1_000_000 + item.id, item.id);
}
const StatusSchema = Type.Union([Type.Literal("todo"), Type.Literal("doing"), Type.Literal("done")], {
  description: "todo (not started), doing (in progress) or done (finished: archived, off the ranked list)",
});
const statusWords: Record<Status, string> = { todo: "not started", doing: "in progress", done: "done" };

// ---- Tool schemas -------------------------------------------------------------------------------

const ColorSchema = Type.Union([
  Type.Literal("blue"), Type.Literal("amber"), Type.Literal("green"), Type.Literal("red"),
  Type.Literal("purple"), Type.Literal("teal"), Type.Literal("pink"), Type.Literal("gray"),
], { description: COLORS.join(", ") });
const ConnectionSchema = Type.Union([
  Type.Object({ kind: Type.Literal("text"), text: Type.String({ minLength: 1, maxLength: 2000, description: "A short piece of information" }) }, { additionalProperties: false }),
  Type.Object({
    kind: Type.Literal("uri"),
    uri: Type.String({ minLength: 3, maxLength: 2048, pattern: URI.source, description: "A URI with a scheme, for example https://… or notion://…" }),
    title: Type.Optional(Type.String({ maxLength: 200, description: "Shown instead of the URI" })),
  }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("file"), path: Type.String({ minLength: 2, maxLength: 4096, pattern: "^/", description: "Absolute path" }) }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("chat"), chatId: Type.String({ minLength: 1, maxLength: 256, pattern: CHAT_ID.source, description: "A Promi chat id (the threads tool shows titles)" }) }, { additionalProperties: false }),
]);
const Connections = Type.Array(ConnectionSchema, { maxItems: MAX_CONNECTIONS, description: "Pieces of information attached to the card: text, links (uri), files or chats" });
const SectionSchema = Type.Object({
  id: Type.Integer({ description: "0 is the built-in Backlog (cards without a section)" }), title: Type.String(), color: ColorSchema,
  position: Type.Integer(), collapsed: Type.Boolean(), backlog: Type.Boolean(),
});
const CardSchema = Type.Object({
  id: Type.Integer(), section: Type.Integer({ description: "Section id; 0 = Backlog" }), title: Type.String(), notes: Type.String(), position: Type.Integer(),
  status: Type.String({ description: "todo, doing or done (done cards are archived)" }), startedAt: Type.Optional(Type.String()),
  archived: Type.Boolean(), archivedAt: Type.Optional(Type.String()), createdAt: Type.String(), updatedAt: Type.String(),
  connections: Type.Array(ConnectionSchema),
  rank: Type.Optional(Type.Integer({ minimum: 1, description: "Place in the ranked list, 1 = most important; absent when unranked or archived" })),
});
export const BoardSchema = Type.Object({ sections: Type.Array(SectionSchema), cards: Type.Array(CardSchema) });
type Board = Static<typeof BoardSchema>;

const Title = Type.String({ minLength: 1, maxLength: 200, description: "Short card title" });
const Notes = Type.String({ maxLength: 4000, description: "Longer notes" });
const Id = Type.Integer({ minimum: 1, description: "Card id (from list)" });
const Index = Type.Integer({ minimum: 0, maximum: 10000, description: "0-based position; omit for the end" });
const Rank = Type.Integer({ minimum: 1, maximum: 10000, description: "1-based place in the ranked list (1 = top); a number past the end means the bottom" });
const SectionRef = Type.String({ minLength: 1, maxLength: 60, description: "Section title (any case) or id, for example \"Someday\"; \"Backlog\" (or 0) means no section" });
const SectionTitle = Type.String({ minLength: 1, maxLength: 60, description: "Section title, unique on the board" });

const board = (db: DatabaseSync): Board => ({ sections: sections(db), cards: cards(db) });

function summary(value: Board, includeArchived: boolean, file: string): string {
  const titles = new Map(value.sections.map((item) => [item.id, item.title]));
  const line = (entry: Board["cards"][number], prefix: string) => {
    const extra = entry.connections.length ? ` [${plural(entry.connections.length, "connection")}]` : "";
    const status = entry.status === "doing" ? " · in progress" : "";
    return `${prefix}#${entry.id} ${entry.title} · ${titles.get(entry.section) ?? `section ${entry.section}`}${status}${extra}${entry.notes ? ` — ${entry.notes.split("\n")[0]}` : ""}`;
  };
  const active = value.cards.filter((entry) => !entry.archived);
  const unranked = active.filter((entry) => entry.rank === undefined).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id);
  const ranked = active.filter((entry) => entry.rank !== undefined).sort((a, b) => a.rank! - b.rank!);
  const archived = value.cards.filter((entry) => entry.archived);
  const lines = [`Todo board (${file}): one list ranked by importance. Each card is not started, in progress or done (done = archived); sections are optional (Backlog = none) and can be hidden on the page.`];
  lines.push(`Sections: ${value.sections.map((item) => {
    const count = active.filter((entry) => entry.section === item.id).length;
    return `${item.title} [${item.id}] (${count}${item.collapsed ? ", hidden" : ""})`;
  }).join(", ")}`);
  lines.push(`\nUnranked (${unranked.length})${unranked.length ? "" : ": none"}`);
  for (const entry of unranked) lines.push(line(entry, "- "));
  lines.push(`\nRanked (${ranked.length})${ranked.length ? "" : ": none"}`);
  for (const entry of ranked) lines.push(line(entry, `${entry.rank}. `));
  if (archived.length) {
    lines.push(`\nDone (${archived.length})${includeArchived ? "" : ": hidden; pass includeArchived to list them"}`);
    if (includeArchived) for (const entry of archived) lines.push(line(entry, "- "));
  }
  return lines.join("\n");
}

/** Every tool returns the whole board (archived cards included) so the page can redraw from any result. */
function boardResult(db: DatabaseSync, file: string, text: string, presentation: string, includeArchived = false) {
  const value = board(db);
  return {
    content: [{ type: "text" as const, text: `${text}\n\n${summary(value, includeArchived, file)}` }],
    structuredContent: value,
    details: { "promi.presentation": { summary: presentation.slice(0, 120) } },
  };
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** One card in full, as the model sees it from get or an @todo#id reference. */
function describe(db: DatabaseSync, item: Card): string {
  const where = sections(db).find((entry) => entry.id === item.section)?.title ?? `section ${item.section}`;
  const place = item.archived ? "done (archived)" : `${statusWords[item.status]}, ${item.rank === undefined ? "unranked" : `ranked ${item.rank}`}`;
  const lines = [`@todo#${item.id} "${item.title}" in ${where}, ${place}, updated ${item.updatedAt}`];
  if (item.notes) lines.push("Notes:", item.notes);
  if (item.connections.length) {
    lines.push("Connections:");
    for (const entry of item.connections) {
      if (entry.kind === "text") lines.push(`- text: ${entry.text}`);
      else if (entry.kind === "uri") lines.push(`- link: ${entry.title ? `${entry.title} <${entry.uri}>` : entry.uri}`);
      else if (entry.kind === "chat") lines.push(`- chat: ${entry.chatId}`);
      else lines.push(`- file: ${entry.path}`);
    }
  }
  return lines.join("\n");
}

const REFERENCE = /@todo#(\d+)\b/gi;
const MAX_REFERENCES = 20;

/** Cards for the `@todo` composer menu: by id prefix or title words, active cards first. */
function suggestions(file: string, query: string): Array<{ value: string; label: string; description: string }> {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return withDatabase(file, "read", (db) => {
    const titles = new Map(sections(db).map((entry) => [entry.id, entry.title]));
    return cards(db)
      .filter((item) => words.every((word) => String(item.id).startsWith(word) || item.title.toLowerCase().includes(word)))
      .sort((a, b) => Number(a.archived) - Number(b.archived))
      .slice(0, 50)
      .map((item) => ({ value: `@todo#${item.id}`, label: `@todo#${item.id}`, description: `${item.title} · ${titles.get(item.section) ?? ""}${item.archived ? " (done)" : item.status === "doing" ? " (in progress)" : ""}` }));
  });
}

/** Caller metadata is supplied by the authenticated host, never tool arguments. */
export interface Caller { chatId?: string; fromPage: boolean }
type BoardResult = ReturnType<typeof boardResult>;
interface BoardTool {
  name: string; label: string; description: string;
  parameters: TSchema; write?: boolean;
  execute(input: unknown, caller: Caller): BoardResult;
}

/** DATA-only API. Omitting stateDir inventories schemas without touching a filesystem. */
export function createBoard(stateDir?: string) {
  const file = () => databasePath(stateDir!);
  const withDb = <T>(mode: "read" | "write", work: (db: DatabaseSync) => T): T => withDatabase(file(), mode, work);
  const result = (db: DatabaseSync, text: string, presentation: string, includeArchived = false) =>
    boardResult(db, file(), text, presentation, includeArchived);
  const tools: BoardTool[] = [];

  const references = (event: { prompt?: unknown }) => {
    // Turns Promi starts itself (a check-in, a resumed run after restart) can arrive without a prompt.
    const prompt = "prompt" in event && typeof event.prompt === "string" ? event.prompt : "";
    const ids = [...new Set([...prompt.matchAll(REFERENCE)].map((match) => Number(match[1])))].slice(0, MAX_REFERENCES);
    if (ids.length === 0) return;
    let text: string;
    try {
      text = withDb("read", (db) => ids.map((id) => {
        try {
          return describe(db, findCard(db, id));
        } catch {
          return `@todo#${id}: there is no such card.`;
        }
      }).join("\n\n"));
    } catch (error) {
      text = `The Todo board could not be read: ${error instanceof Error ? error.message : String(error)}`;
    }
    return {
      message: {
        customType: "todo-board-references",
        content: `The user's message references cards on their shared Todo board (change them with the todo_board tool):\n\n${text}`,
        display: false,
      },
    };
  };


  const ops = new Map<string, { write: boolean; parameters: TSchema; run(db: DatabaseSync, input: never, caller: Caller): BoardResult }>();
  const op = <P extends TSchema>(write: boolean, parameters: P, run: (db: DatabaseSync, input: Static<P>, caller: Caller) => BoardResult) => {
    const kind = (parameters as unknown as { properties: { kind: { const: string } } }).properties.kind.const;
    ops.set(kind, { write, parameters, run: run as (db: DatabaseSync, input: never, caller: Caller) => BoardResult });
  };
  const kind = <K extends string>(value: K) => Type.Literal(value);
  /** A change reports itself and the cards it touched; only list returns the whole board. */
  const changed = (db: DatabaseSync, text: string, presentation: string, ids: readonly number[] = []) => {
    const titles = new Map(sections(db).map((item) => [item.id, item.title]));
    const lines = ids.flatMap((id) => {
      try {
        const item = findCard(db, id);
        const place = item.archived ? "done" : `${statusWords[item.status]}, ${item.rank === undefined ? "unranked" : `rank ${item.rank}`}`;
        return [`#${item.id} ${item.title} · ${titles.get(item.section) ?? `section ${item.section}`} · ${place}`];
      } catch { return []; }
    });
    const value = board(db);
    return {
      content: [{ type: "text" as const, text: lines.length ? `${text}\n${lines.join("\n")}` : text }],
      structuredContent: value,
      details: { "promi.presentation": { summary: presentation.slice(0, 120) } },
    };
  };

  // ---- Cards ----

  op(false, Type.Object({ kind: kind("list"), includeArchived: Type.Optional(Type.Boolean({ description: "Also list done cards" })) }, { additionalProperties: false }),
    (db, input) => result(db, "Current board.", "Read the todo board", input.includeArchived === true));

  op(false, Type.Object({ kind: kind("get"), ids: Type.Array(Id, { minItems: 1, maxItems: MAX_REFERENCES }) }, { additionalProperties: false }),
    (db, input) => changed(db, input.ids.map((id) => describe(db, findCard(db, id))).join("\n\n"), `Read ${plural(input.ids.length, "card")}`));

  op(true, Type.Object({
    kind: kind("add"), title: Title, notes: Type.Optional(Notes), section: Type.Optional(SectionRef),
    status: Type.Optional(Type.Union([Type.Literal("todo"), Type.Literal("doing")], { description: "todo (default) or doing (in progress)" })),
    rank: Type.Optional(Rank), connections: Type.Optional(Connections),
    linkChat: Type.Optional(Type.Boolean({ description: "Link this chat to the card (default true)" })),
  }, { additionalProperties: false }), (db, input, caller) => {
    const target = input.section === undefined ? backlog(db) : findSection(db, input.section);
    // The chat that adds a card is linked to it; a card added on the board page has no chat of its own.
    const link = caller.chatId && !caller.fromPage && input.linkChat !== false ? [{ kind: "chat", chatId: caller.chatId }] : [];
    const time = now();
    const title = input.title.trim() || input.title;
    const inserted = db.prepare("INSERT INTO cards (section_id, title, notes, position, started_at, created_at, updated_at, connections) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(column(target), title, input.notes ?? "", 1_000_000, input.status === "doing" ? time : null, time, time, writeConnections([...(input.connections ?? []), ...link]));
    const id = Number(inserted.lastInsertRowid);
    place(db, column(target), id);
    if (input.rank !== undefined) {
      const list = rankedIds(db);
      list.splice(Math.min(input.rank - 1, list.length), 0, id);
      writeRanks(db, list);
    }
    normalize(db);
    return changed(db, `Added${link.length ? ", linked to this chat" : ""}:`, `Added "${title}" to ${target.title}`, [id]);
  });

  op(true, Type.Object({
    kind: kind("update"),
    ids: Type.Array(Id, { minItems: 1, maxItems: 500, description: "Cards to change; title, notes and connections need exactly one" }),
    title: Type.Optional(Title), notes: Type.Optional(Notes), status: Type.Optional(StatusSchema),
    section: Type.Optional(SectionRef),
    connections: Type.Optional(Connections),
    addConnections: Type.Optional(Type.Array(ConnectionSchema, { minItems: 1, maxItems: MAX_CONNECTIONS, description: "Connections to append" })),
    linkThisChat: Type.Optional(Type.Boolean({ description: "true links this chat to the cards, false removes that link" })),
  }, { additionalProperties: false }), (db, input, caller) => {
    const ids = [...new Set(input.ids)];
    if (ids.length > 1 && (input.title !== undefined || input.notes !== undefined || input.connections !== undefined)) throw new Error("title, notes and connections change one card at a time");
    if (input.linkThisChat !== undefined && !caller.chatId) throw new Error("This chat has no id to link");
    const target = input.section === undefined ? undefined : findSection(db, input.section);
    const before = ids.map((id) => findCard(db, id));
    for (const item of before) {
      let list: unknown[] = [...(input.connections ?? item.connections), ...(input.addConnections ?? [])];
      if (input.linkThisChat === true) list.push({ kind: "chat", chatId: caller.chatId });
      if (input.linkThisChat === false) list = list.filter((entry) => !(entry && typeof entry === "object" && (entry as Connection).kind === "chat" && (entry as { chatId?: string }).chatId === caller.chatId));
      db.prepare("UPDATE cards SET title = ?, notes = ?, connections = ?, section_id = ?, updated_at = ? WHERE id = ?")
        .run(input.title?.trim() || item.title, input.notes ?? item.notes, writeConnections(list), target ? column(target) : column(findSection(db, item.section)), now(), item.id);
      if (input.status !== undefined) setStatus(db, item, input.status);
    }
    normalize(db);
    const what = [
      input.title !== undefined || input.notes !== undefined || input.connections !== undefined || input.addConnections !== undefined ? "edited" : "",
      target ? `moved to ${target.title}` : "",
      input.status ? `marked ${statusWords[input.status]}` : "",
      input.linkThisChat === true ? "linked to this chat" : input.linkThisChat === false ? "unlinked from this chat" : "",
    ].filter(Boolean).join(", ") || "unchanged";
    const label = ids.length === 1 ? `"${input.title ?? before[0]!.title}"` : plural(ids.length, "card");
    return changed(db, `${what[0]!.toUpperCase()}${what.slice(1)}:`, `${what[0]!.toUpperCase()}${what.slice(1)} ${label}`, ids);
  });

  op(true, Type.Object({
    kind: kind("rank"),
    ids: Type.Array(Id, { minItems: 1, maxItems: 500, description: "Cards in the order they should appear" }),
    rank: Type.Optional(Rank),
    before: Type.Optional(Type.Integer({ minimum: 1, description: "Put the cards just above this ranked card" })),
    after: Type.Optional(Type.Integer({ minimum: 1, description: "Put the cards just below this ranked card" })),
    unrank: Type.Optional(Type.Boolean({ description: "Send the cards back to the unranked inbox" })),
  }, { additionalProperties: false }), (db, input) => {
    const ids = [...new Set(input.ids)];
    const chosen = ids.map((id) => findCard(db, id));
    const archived = chosen.filter((item) => item.archived);
    if (archived.length) throw new Error(`${archived.map((item) => `#${item.id}`).join(", ")} ${archived.length === 1 ? "is" : "are"} done; reopen with update status first`);
    if ([input.rank, input.before, input.after, input.unrank || undefined].filter((value) => value !== undefined).length > 1) throw new Error("Give only one of rank, before, after or unrank");
    const list = rankedIds(db).filter((id) => !ids.includes(id));
    if (input.unrank) {
      db.prepare(`UPDATE cards SET rank = NULL WHERE id IN (${ids.map(() => "?").join(", ")})`).run(...ids);
      writeRanks(db, list);
      normalize(db);
      return changed(db, "Unranked:", `Unranked ${plural(ids.length, "card")}`, ids);
    }
    const anchorIndex = (anchor: number) => {
      if (ids.includes(anchor)) throw new Error(`#${anchor} is one of the cards being placed`);
      const index = list.indexOf(anchor);
      if (index < 0) throw new Error(`#${anchor} is not ranked; rank it first or use rank`);
      return index;
    };
    const at = input.before !== undefined ? anchorIndex(input.before)
      : input.after !== undefined ? anchorIndex(input.after) + 1
      : Math.min((input.rank ?? 1) - 1, list.length);
    list.splice(at, 0, ...ids);
    writeRanks(db, list);
    normalize(db);
    const label = ids.length === 1 ? `"${chosen[0]!.title}"` : plural(ids.length, "card");
    return changed(db, "Ranked:", `Ranked ${label} at ${at + 1}`, ids);
  });

  op(true, Type.Object({ kind: kind("delete"), ids: Type.Array(Id, { minItems: 1, maxItems: 500 }) }, { additionalProperties: false }), (db, input) => {
    const gone = [...new Set(input.ids)].map((id) => findCard(db, id));
    for (const item of gone) db.prepare("DELETE FROM cards WHERE id = ?").run(item.id);
    normalize(db);
    const label = gone.length === 1 ? `"${gone[0]!.title}"` : plural(gone.length, "card");
    return changed(db, `Deleted ${gone.map((item) => `#${item.id} "${item.title}"`).join(", ")}.`, `Deleted ${label}`);
  });

  // ---- Sections ----

  op(true, Type.Object({ kind: kind("add_section"), title: SectionTitle, color: Type.Optional(ColorSchema) }, { additionalProperties: false }), (db, input) => {
    const existing = ownSections(db);
    if (existing.length >= MAX_SECTIONS) throw new Error(`The board already has ${MAX_SECTIONS} sections`);
    const title = uniqueTitle(db, input.title);
    const used = new Set(existing.map((item) => item.color));
    const color = input.color ?? COLORS.find((name) => !used.has(name)) ?? "gray";
    const inserted = db.prepare("INSERT INTO sections (title, color, position, created_at) VALUES (?, ?, ?, ?)").run(title, color, 1_000_000, now());
    placeSection(db, Number(inserted.lastInsertRowid));
    return changed(db, `Added section "${title}" [${Number(inserted.lastInsertRowid)}].`, `Added section "${title}"`);
  });

  op(true, Type.Object({
    kind: kind("update_section"), section: SectionRef,
    title: Type.Optional(SectionTitle), color: Type.Optional(ColorSchema),
    collapsed: Type.Optional(Type.Boolean({ description: "Hide the section's cards on the page" })),
    index: Type.Optional(Index),
  }, { additionalProperties: false }), (db, input) => {
    const before = findSection(db, input.section);
    if (before.backlog) {
      if (input.title !== undefined || input.color !== undefined || input.index !== undefined) throw new Error("The Backlog can only be hidden or shown");
      if (input.collapsed !== undefined) db.prepare("INSERT INTO settings (key, value) VALUES ('backlog_hidden', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(input.collapsed ? "1" : "0");
      return changed(db, `${input.collapsed ? "Hid" : "Showed"} the Backlog.`, `${input.collapsed ? "Hid" : "Showed"} the Backlog`);
    }
    const title = input.title === undefined ? before.title : uniqueTitle(db, input.title, before.id);
    db.prepare("UPDATE sections SET title = ?, color = ?, collapsed = ? WHERE id = ?")
      .run(title, input.color ?? before.color, input.collapsed === undefined ? Number(before.collapsed) : Number(input.collapsed), before.id);
    if (input.index !== undefined) placeSection(db, before.id, input.index);
    const change = title !== before.title ? `Renamed "${before.title}" to "${title}"` : `Updated section "${title}"`;
    return changed(db, `${change}.`, change);
  });

  op(true, Type.Object({
    kind: kind("delete_section"), section: SectionRef,
    moveCardsTo: Type.Optional(SectionRef),
    deleteCards: Type.Optional(Type.Boolean({ description: "Delete the section's cards instead of moving them" })),
  }, { additionalProperties: false }), (db, input) => {
    const target = findSection(db, input.section);
    if (target.backlog) throw new Error("The Backlog is built in and cannot be deleted");
    const held = cards(db).filter((item) => item.section === target.id);
    let outcome = "";
    if (held.length > 0) {
      if (input.deleteCards === true && input.moveCardsTo === undefined) {
        db.prepare("DELETE FROM cards WHERE section_id = ?").run(target.id);
        outcome = ` Deleted ${plural(held.length, "card")}.`;
      } else {
        const destination = input.moveCardsTo === undefined ? backlog(db) : findSection(db, input.moveCardsTo);
        if (destination.id === target.id) throw new Error("Move the cards to a different section");
        db.prepare("UPDATE cards SET section_id = ?, position = position + ? WHERE section_id = ?").run(column(destination), 1_000_000, target.id);
        outcome = ` Moved ${plural(held.length, "card")} to ${destination.title}.`;
      }
    }
    db.prepare("DELETE FROM sections WHERE id = ?").run(target.id);
    placeSection(db);
    normalize(db);
    return changed(db, `Deleted section "${target.title}".${outcome}`, `Deleted section "${target.title}"`);
  });

  const parameters = Type.Union([...ops.values()].map((item) => item.parameters));
  tools.push({
    name: "todo_board",
    label: "Todo board",
    description: [
      "The user's shared todo board: one list of cards ranked by importance (1 = most important; new cards start unranked, in an inbox), each not started, in progress or done (done = archived, off the ranked list), in an optional section (Backlog = none). Users reference a card as @todo#<id>.",
      "list: the whole board with ids (done cards only with includeArchived). get: cards in full, with notes and connections.",
      "add: a new card, unranked and not started unless rank or status is given (rank only when the user asked for a place); linked to this chat unless linkChat is false.",
      "update: change cards. Several ids can move section, change status (done archives; leaving done brings a card back unranked) or link/unlink this chat; title, notes and connections (replaces the list; addConnections appends) take one id.",
      "rank: place ids, in that order, at rank (default 1), before or after a ranked card, or unrank them; to rank the whole board pass every active id best first, then tell the user briefly what moved.",
      "delete: permanently; prefer update status done for finished work. add_section / update_section (rename, recolor, hide with collapsed, reorder with index; the Backlog can only be hidden) / delete_section (cards go to the Backlog or moveCardsTo, or deleteCards).",
    ].join(" "),
    parameters,
    write: true,
    execute(input, caller) {
      const name = input && typeof input === "object" && "kind" in input ? (input as { kind: unknown }).kind : undefined;
      const chosen = typeof name === "string" ? ops.get(name) : undefined;
      if (!chosen) throw new Error(`kind must be one of ${[...ops.keys()].join(", ")}`);
      if (!Check(chosen.parameters, input)) throw new Error(`Invalid arguments for todo_board ${String(name)}`);
      return withDb(chosen.write ? "write" : "read", (db) => chosen.run(db, input as never, caller));
    },
  });

  return { tools, references, suggestions: (query: string) => suggestions(file(), query) };
}
