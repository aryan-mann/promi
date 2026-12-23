---
name: kanban-todo
description: "Read, write, rank and update the user's shared todo board (one ranked list of cards, each not started, in progress or done, optionally grouped by sections such as Someday; cards without one are in the Backlog), directly with SQL at the active database path reported by the todo_board list call or through the todo_board tool. Use when the user asks about their todo board, kanban or priorities, or to add, rank, prioritise, start, move, finish, archive, edit or delete cards or sections, or to bulk-edit or query the board."
---

# Todo board

One board is shared by every chat. The user opens it as **Todo board** from the canvas **+** menu in
any chat; the page re-reads the database every few seconds, so changes show up on their own.

The board is **one list ranked by importance** across all cards (rank 1 is the most important).
Each card has a **status** shown by its checkbox: not started (empty), in progress (half filled) or
done (ticked). **Done means archived**: done cards leave the ranked list and hide behind the page's
Done chip. **Sections are optional** groups; a card without one is in the built-in **Backlog**. The
page shows a chip per section (Backlog first) that hides or shows its cards, and a card keeps its
rank when it changes section. New cards start **unranked** and not started, in an inbox at the top of
the page that the user ranks down to zero.

- **Database:** call `todo_board` with `kind: "list"` first and use the absolute database path it reports in its
  text output. The host chooses the active profile's state directory; never infer it from HOME or
  assume a default profile. For the SQL snippets, explicitly supply this exact path as `TODO_DB`.
  If the tool or its reported path is unavailable, stop rather than guessing.
- **Two ways to change it:** the `todo_board` tool (it enforces every rule below; changes report
  the cards they touched), or SQL for bulk edits, reports and anything the tools do not cover. Prefer the tools
  for one or two changes when they are available.
- The snippets use Python's built-in `sqlite3` module; Node's `node:sqlite` is another option.
- Read-only inspection must use SQLite URI `mode=ro` and `PRAGMA query_only = ON`, never
  `immutable=1` for a live board. Deliberate edits use `mode=rw` so a missing path cannot create a
  different database. Never replace the live file, manipulate its sidecars or change its journal
  mode. For a live backup use SQLite's online backup API, not a filesystem copy.

## Schema (version 5)

`PRAGMA user_version` is the schema version. Only work on version **5**. If it is higher, stop and
tell the user the plugin is newer than these instructions. Never change the schema yourself.

```sql
CREATE TABLE sections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL UNIQUE COLLATE NOCASE,  -- 1..60 chars, unique ignoring case
  color TEXT NOT NULL DEFAULT 'gray',         -- blue amber green red purple teal pink gray
  position INTEGER NOT NULL,                  -- chip order, 0..n-1
  collapsed INTEGER NOT NULL DEFAULT 0,       -- 1 = the page hides this section's cards
  created_at TEXT NOT NULL
);
CREATE TABLE cards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  section_id INTEGER REFERENCES sections (id), -- NULL = the Backlog (no section)
  title TEXT NOT NULL,                        -- 1..200 chars
  notes TEXT NOT NULL DEFAULT '',             -- up to 4000 chars
  position INTEGER NOT NULL,                  -- order among the section's active cards (follows rank)
  started_at TEXT,                            -- set = in progress (only while not done)
  archived_at TEXT,                           -- set = done (archived: off the ranked list)
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  connections TEXT NOT NULL DEFAULT '[]',     -- JSON array, see below
  rank INTEGER                                -- 1 = most important; NULL = unranked (the inbox)
);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);  -- backlog_hidden = '1' hides the Backlog
```

Status: **done** = `archived_at IS NOT NULL`; **in progress** = `archived_at IS NULL AND started_at IS
NOT NULL`; otherwise **not started**. `rank` is dense across the whole board: active ranked cards are
numbered `1..n` with no gaps or repeats, whatever their section. Done cards have no rank and no
`started_at`. The tools (and the page) show the Backlog as section id `0` named "Backlog"; in the
table it is `section_id IS NULL`, and no row in `sections` may be called Backlog.

`connections` holds pieces of information attached to a card, at most 50, each one of:

- `{"kind": "text", "text": "..."}` (up to 2000 chars)
- `{"kind": "uri", "uri": "https://...", "title": "..."}` (any URI with a scheme; `title` is optional)
- `{"kind": "file", "path": "/absolute/path"}`
- `{"kind": "chat", "chatId": "..."}`: a Promi chat about the card, which the board can open

`add` links the chat that calls it unless `linkChat: false`. When the user asks to link (or
unlink) the current chat to a card, use `update` with `linkThisChat: true` (or `false`);
don't add chat connections by hand, since only Promi knows this chat's id. `threads` (operation `list`)
gives a linked chat's title.

The column must stay a JSON array (a CHECK enforces it). Write it with `json.dumps(list)`; entries that do
not match a shape above are dropped when the board reads them.

Times are UTC ISO 8601 with milliseconds, e.g. `2026-10-15T18:50:00.000Z`.

## Rules for every write

1. Open the explicitly supplied existing database with a busy timeout, turn on foreign keys, and
   keep rollback journaling (never switch to WAL or change its journal mode).
2. Check `user_version` is 5.
3. Do the whole change in one `BEGIN IMMEDIATE` … `COMMIT`.
4. Keep ranks dense: after ranking, unranking, finishing, reopening or deleting cards, renumber the
   active ranked cards `1..n` in their order (`renumber_ranks` below). Marking done sets
   `archived_at`, `rank = NULL` and `started_at = NULL`; reopened and new cards stay unranked unless
   the user asked for a place. Then renumber each affected
   section's **active** cards `0..n-1` (unranked first, then by rank); after adding, moving or
   deleting a section, renumber sections `0..n-1`. The tools repair ranks and positions on their next
   change, but leave the table consistent yourself.
5. Set `updated_at` to now on every card you change (status changes included).
6. Section titles stay unique ignoring case and are never "Backlog". Before deleting a section, move
   its cards (done ones included) to another section or to the Backlog (`section_id = NULL`), or,
   only if the user agreed, delete them.
7. Ask before deleting cards or sections; marking done is the normal way to clear finished work.

## Python helpers

```python
import json, os, sqlite3
from datetime import datetime, timezone
from pathlib import Path

# TODO_DB must be explicitly set to the absolute path just reported by the list call.
raw_path = os.environ.get("TODO_DB")
if not raw_path or not Path(raw_path).is_absolute():
    raise SystemExit("Set TODO_DB to the absolute database path reported by the list call")
DB = Path(raw_path)

def connect(*, write=False):
    mode = "rw" if write else "ro"  # never create a missing database
    db = sqlite3.connect(f"{DB.as_uri()}?mode={mode}", uri=True,
                         timeout=5, isolation_level=None)  # explicit transactions below
    db.row_factory = sqlite3.Row
    if not write:
        db.execute("PRAGMA query_only = ON")
    db.execute("PRAGMA foreign_keys = ON")
    version = db.execute("PRAGMA user_version").fetchone()[0]
    if version != 5:
        db.close()
        raise SystemExit(f"todo.sqlite has schema {version}; these instructions cover 5")
    return db

def now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")

def section_id(db, ref):
    """A section by title (any case) or id; None for the Backlog."""
    if str(ref).strip().lower() in ("backlog", "0", "none"):
        return None
    row = db.execute("SELECT id FROM sections WHERE title = ? COLLATE NOCASE", (str(ref),)).fetchone()
    if row is None and str(ref).isdigit():
        row = db.execute("SELECT id FROM sections WHERE id = ?", (int(ref),)).fetchone()
    if row is None:
        raise SystemExit(f"No section {ref!r}")
    return row["id"]

def ranked(db):
    """Active ranked card ids, most important first."""
    return [r[0] for r in db.execute(
        "SELECT id FROM cards WHERE archived_at IS NULL AND rank IS NOT NULL ORDER BY rank, id")]

def renumber_ranks(db, ids=None):
    """Give ids (default: the current order) ranks 1..n and clear archived cards' ranks."""
    db.execute("UPDATE cards SET rank = NULL, started_at = NULL WHERE archived_at IS NOT NULL")
    db.executemany("UPDATE cards SET rank = ? WHERE id = ?", [(i + 1, cid) for i, cid in enumerate(ranked(db) if ids is None else ids)])

def renumber_cards(db, sid):
    ids = [r[0] for r in db.execute(
        "SELECT id FROM cards WHERE section_id IS ? AND archived_at IS NULL "
        "ORDER BY rank IS NOT NULL, rank, position, id", (sid,))]
    db.executemany("UPDATE cards SET position = ? WHERE id = ?", [(i, cid) for i, cid in enumerate(ids)])

def renumber_sections(db):
    ids = [r[0] for r in db.execute("SELECT id FROM sections ORDER BY position, id")]
    db.executemany("UPDATE sections SET position = ? WHERE id = ?", [(i, sid) for i, sid in enumerate(ids)])
```

Set `TODO_DB` to the exact path from the list call, then run the snippets with
`TODO_DB='/absolute/path/reported/by/the/tool/todo.sqlite' python3 - <<'EOF' … EOF`, pasting the
helpers first. This placeholder is not a default path; substitute the reported path explicitly.
`connect()` is read-only; only the writing examples opt in with `connect(write=True)`.

## Reading

```python
db = connect()
rows = db.execute("SELECT cards.id, cards.title, cards.rank, cards.started_at, "
                  "COALESCE(sections.title, 'Backlog') AS section "
                  "FROM cards LEFT JOIN sections ON sections.id = cards.section_id WHERE archived_at IS NULL "
                  "ORDER BY cards.rank IS NOT NULL, cards.rank, cards.created_at DESC").fetchall()
for c in rows:
    place = "new" if c["rank"] is None else f"{c['rank']:>3}"
    print(f"{place}. #{c['id']} {c['title']} · {c['section']}{' · in progress' if c['started_at'] else ''}")
```

Useful queries: done cards are `archived_at IS NOT NULL` (newest first by `archived_at DESC`);
in-progress cards are `archived_at IS NULL AND started_at IS NOT NULL`; stale cards are
`archived_at IS NULL AND updated_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-14 days')`;
search with `title LIKE ? OR notes LIKE ?`; cards linking a URL with
`EXISTS (SELECT 1 FROM json_each(connections) WHERE json_extract(value, '$.uri') LIKE ?)`.

## Writing

Add a card (unranked and in the Backlog, so it lands in the inbox):

```python
db = connect(write=True); db.execute("BEGIN IMMEDIATE")
sid = section_id(db, "Backlog"); t = now()
db.execute("INSERT INTO cards (section_id, title, notes, position, created_at, updated_at) VALUES (?, ?, ?, -1, ?, ?)",
           (sid, "Write the eval summary", "Details or links", t, t))
renumber_cards(db, sid)
db.execute("COMMIT")
```

Rank cards: build the new order and renumber. Here card 12 goes to rank 3 and the unranked card 30
goes just below card 7:

```python
db = connect(write=True); db.execute("BEGIN IMMEDIATE")
order = [cid for cid in ranked(db) if cid not in (12, 30)]
order.insert(2, 12)
order.insert(order.index(7) + 1, 30)
renumber_ranks(db, order)
for (sid,) in db.execute("SELECT DISTINCT section_id FROM cards WHERE id IN (12, 30)").fetchall(): renumber_cards(db, sid)  # sid may be None
db.execute("COMMIT")
```

Change a card's section (it keeps its rank):

```python
db = connect(write=True); db.execute("BEGIN IMMEDIATE")
card, target = 12, section_id(db, "Someday")  # or "Backlog" for no section
old = db.execute("SELECT section_id FROM cards WHERE id = ?", (card,)).fetchone()[0]
db.execute("UPDATE cards SET section_id = ?, updated_at = ? WHERE id = ?", (target, now(), card))
renumber_cards(db, target); renumber_cards(db, old)
db.execute("COMMIT")
```

Edit, start, finish or reopen:

```python
db = connect(write=True); db.execute("BEGIN IMMEDIATE"); t = now()
db.execute("UPDATE cards SET title = ?, notes = ?, updated_at = ? WHERE id = ?", ("New title", "New notes", t, 7))
# Append a connection:
row = db.execute("SELECT connections FROM cards WHERE id = ?", (7,)).fetchone()
items = json.loads(row["connections"]) + [{"kind": "uri", "uri": "https://example.com/review/1", "title": "PR"}]
db.execute("UPDATE cards SET connections = ?, updated_at = ? WHERE id = ?", (json.dumps(items), t, 7))
# Mark card 9 in progress (keeps its rank):
db.execute("UPDATE cards SET started_at = ?, updated_at = ? WHERE id = ? AND archived_at IS NULL", (t, t, 9))
# Mark card 9 done (off the ranked list):
db.execute("UPDATE cards SET archived_at = ?, started_at = NULL, rank = NULL, updated_at = ? WHERE id = ?", (t, t, 9))
# Reopen card 14 (not started); it comes back unranked:
db.execute("UPDATE cards SET archived_at = NULL, started_at = NULL, rank = NULL, updated_at = ?, position = -1 WHERE id = ?", (t, 14))
renumber_ranks(db)
for s in {db.execute("SELECT section_id FROM cards WHERE id = ?", (i,)).fetchone()[0] for i in (9, 14)}: renumber_cards(db, s)
db.execute("COMMIT")
```

Sections:

```python
db = connect(write=True); db.execute("BEGIN IMMEDIATE")
# Add (fails with IntegrityError if the title is taken, ignoring case):
db.execute("INSERT INTO sections (title, color, position, created_at) VALUES (?, ?, 1000000, ?)", ("Someday", "purple", now()))
# Rename, recolor, or hide its cards on the page (collapsed = 1):
db.execute("UPDATE sections SET title = ?, color = ?, collapsed = ? WHERE id = ?", ("Later", "teal", 1, section_id(db, "Someday")))
# Hide or show the Backlog:
db.execute("INSERT INTO settings (key, value) VALUES ('backlog_hidden', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", ("0",))
# Delete after moving its cards to the Backlog:
gone, keep = section_id(db, "Later"), None
db.execute("UPDATE cards SET section_id = ?, updated_at = ? WHERE section_id = ?", (keep, now(), gone))
db.execute("DELETE FROM sections WHERE id = ?", (gone,))
renumber_cards(db, keep); renumber_sections(db)
db.execute("COMMIT")
```

## Tools

When the `todo_board` tool is available it does the same with the rules built in. Pick an operation with `kind`:
`list { includeArchived? }` (the whole board; done cards only with `includeArchived`), `get { ids }` (notes and connections in full),
`add { title, notes?, section?, status? (todo | doing), rank?, connections? }` (Backlog, unranked and not started by default),
`update { ids, title?, notes?, status? (todo | doing | done), section?, connections? (replaces), addConnections? (appends), linkThisChat? }`
(several ids can change status or section together; title, notes and connections take one id; moving keeps the rank and status),
`rank { ids, rank? | before? | after? | unrank? }` (places the ids in that order; default rank 1), `delete { ids }`,
`add_section { title, color? }`, `update_section { section, title?, color?, collapsed?, index? }` (the Backlog only takes `collapsed`),
`delete_section { section, moveCardsTo? | deleteCards? }` (cards go to the Backlog by default).
Sections are named by title or id; the Backlog is `"Backlog"` or `0`.

After a change, tell the user what changed on the board in a sentence; there is no need to show SQL.

## Ranking for the user

When the user asks you to prioritise, rank or sort the board (or the inbox), read the cards with
their notes, decide an order, and apply it with `kind: "rank"` (or the SQL above). Then report
briefly what moved and why, for example "Moved #24 to 1: it blocks the next milestone." Rank only when
asked; leave new cards unranked unless the user gave a place.

## References in chat

The user can write `@todo#12` in a message (typing `@todo` in the message box lists cards). The plugin
then gives the model that card's section, status, rank, notes and connections with the message, so there is no need
to look it up again. Use the same form when pointing the user at a card.
