# Todo board

A shared todo list for Promi: one list ranked by importance. Each card is not started, in progress
or done, and optionally in a section; cards without one are in the built-in Backlog.

- **Enable:** Todo board is an optional built-in feature, off by default. Enable it in Settings →
  Plugins, then Reload to make its tools and skill available to open chats. Its package alias is
  `promi:todo-board`, resolved by the Promi distribution.
- **Data:** `<stateDir>/todo.sqlite`, one board for every chat in the active profile. The extension
  obtains the absolute `stateDir` from the public `promi:host-info` answer; it never infers a Promi
  profile from a home directory or Pi's agent directory. A standalone, non-Promi Pi host falls back
  to `state/` next to its agent directory. Database allocation is lazy: opening the page, calling a
  board tool or using a complete `@todo` reference/completion opens it, not startup or unrelated
  autocomplete. `todo_board` `list` reports the actual absolute database path in its text output;
  use that path for SQL, not a guessed profile. Tables `sections`, `cards` and `settings`; schema
  version in `PRAGMA user_version` (currently 5, migrated automatically from 1–4; before upgrading an
  existing board the plugin copies it to `todo.sqlite.v<old>-backup`). Database and migration backups
  use mode `0600`, including files from earlier releases on first board use. Rollback journaling,
  busy timeout 5 s. Plugin `dataVersion` 5, so Promi warns before an older copy of the plugin runs
  over this data.
- **Status:** done is `cards.archived_at` (done cards leave the ranked list), in progress is
  `cards.started_at`. Reopening a done card brings it back unranked.
- **Sections:** optional; `cards.section_id IS NULL` is the Backlog, shown to tools and the page as
  section `0` named "Backlog" (it can be hidden, not renamed or deleted; `settings.backlog_hidden`).
  Deleting a section moves its cards to the Backlog unless told otherwise.
- **Ranking:** `cards.rank` is 1..n across all active cards (1 = most important); `NULL` means
  unranked. New cards are unranked; finishing drops the rank; changing section keeps it.
- **Migrations:** schema 4 ranked existing cards in their old column order. Schema 5 turned the
  Todo / Doing / Done sections (and similar names) into statuses and removed them: Todo cards went to
  the Backlog, Doing cards to the Backlog in progress, Done cards became done. The card id counter is
  kept, so ids are never reused.
- **Tool:** one `todo_board` tool with a `kind`: `list`, `get`, `add`, `update` (several ids for
  status or section; one id for title, notes and connections), `rank`, `delete`, `add_section`,
  `update_section` and `delete_section`. `list` returns the whole board as text; changes describe only
  the cards they touched. Every kind returns the full board (done cards included) as
  `structuredContent`. Cards carry `connections`: text, links (`uri`, optional `title`) and absolute
  file paths, plus linked chats (`{kind:"chat",chatId}`). `add` links the chat that calls it (not
  when the page adds a card) unless `linkChat: false`; `update`
  `linkThisChat` links or unlinks the calling chat. The chat id comes from Promi's `promi:host-info`
  answer (`chatId`), which needs a Promi that provides it; elsewhere nothing is linked.
- **References:** typing `@todo` in the message box suggests cards and inserts `@todo#<id>`; a message
  with such references brings those cards' details to the model (a hidden `before_agent_start`
  message).
- **Canvas:** a chat panel (canvas **+** menu in any chat) showing the board. Promi's existing host
  boundary requires a first message in an unsaved draft before its page tools can run; use a saved
  chat or send that first message. The page has no file access;
  it changes the board only through the tools above with `window.tools.call()` (page capability
  `tools.call`, limited by its `tools` list, plus `present` to open file connections, `threads` for
  linked chat titles and `notify` to start a new chat). Opening a chat uses Promi's
  `window.chats.open()`; without it the board says it can't open chats.
  - Top: an add bar (Enter adds to the chosen section, Backlog by default, unranked), a text filter
    (`/`), a chip per section, Backlog first, that shows or hides its cards (Shift-click shows only
    that section; saved on the board), a Done chip (starts hidden) and a sections editor.
  - List: the Unranked inbox, then the ranked cards numbered by rank, then Done when shown. Drag a row
    (mouse, or the grip on touch) to rank it; dropping into the inbox unranks it. Each row's checkbox
    cycles not started → in progress (half filled) → done (ticked) → not started. The row menu (⋯,
    right-click, long-press or `M`) sets the status, moves to the top, up, down or bottom, unranks,
    changes section, opens a linked chat (`O`), starts a new chat about the card (`W`: a chat primed
    with the card, linked to it, then opened), copies `@todo#id` or deletes. A row with linked chats
    shows a chat button (with a count when there are several); a menu item runs from the key shown beside it.
  - Keyboard (`?` lists them all): `↑`/`↓` select, `Space`/`X` next status, `P` in progress, `D` done,
    `Alt+↑`/`Alt+↓` move, `T` top, `B` bottom, `U` unrank, `S` section (type its first letter),
    `C` copy reference, `Enter` open, `N` add, `Ctrl/⌘+Z` undo the last change (also in each toast).
  - Card dialog: title, status, section, notes and connections; file connections open in the canvas,
    links can be copied (pages cannot open them).
  - Refreshes every 5 s while idle and when focused, keeping the focused row.
  - Styling retains v0.7.0's browser `prefers-color-scheme` behavior. This packaging change does not
    add a bridge for manual app appearance overrides when the browser's color scheme differs.

- **Skill:** `kanban-todo` explains the schema and how to read, rank and change the database directly
  (Python `sqlite3`) or through the tools.
- **SQL inspection:** first call `todo_board` `list`, then explicitly set `TODO_DB` to the absolute
  path it reports. The skill's Python helpers open inspection connections with SQLite URI `mode=ro`
  and `PRAGMA query_only = ON`; deliberate edits open the existing database with `mode=rw`.
  Neither uses a home-directory fallback or creates a missing database.
- **Unit tests:** from this folder, run
  `PROMI_CHECKOUT=/absolute/path/to/promi-checkout node --test tests/extension.test.mjs`.
  An explicit checkout is required to resolve the public Pi and TypeBox dependencies. Tests use
  only generated fixtures in a temporary directory, isolate HOME and Pi's agent directory, and
  accept no external database option. They test deterministic plugin logic, not Promi integration;
  the repository's core workflow tests own discovery, compiled loading, page access and transport.
  The repository's `pnpm test:full` runs these unit cases through an isolated Vitest adapter as well.

## Switching from a local Todo board

The built-in keeps identity `todo-board`, version `0.7.0`, tool names and `dataVersion: 5`.
Fresh profiles start off. An already activated local current remains the sole owner until you
explicitly remove it; its saved on/off preference is not changed. Machine-installed duplicates are
skipped with a diagnostic and do not grant activation to the built-in.

After the new Promi build has been verified and you choose to run it:

1. Use the supported local lifecycle **Remove** action for Todo board. This turns the local owner
   off but retains its current, previous and pending copies. It never deletes or copies board data.
2. In Settings → Plugins → Optional, enable **Todo board**, then choose **Reload**. The bundled
   tools, skill and page use the same active-profile `state/todo.sqlite`. A v5 board needs no migration.
3. Open the board and approve its page access separately. Source-bound page approvals are not
   carried across the implementation switch. File connections keep normal filesystem checks;
   page tools keep normal security policies.
4. Keep the authoring source and retained copies until the successor works for you. **Restore** or
   **Roll back** can select retained local code again; the data-version guard still applies. No
   source cleanup or installed-copy deletion is part of this switch.

A newer local data contract is refused rather than guessed. When bundled code can use a newer
format, the host advances the retained local data-version fence first, so old rollback code cannot
silently misread it. Direct user-managed Pi package declarations are preserved: if you manually
added duplicate Todo tools there, resolve them through their supported settings flow before the
switch. This transition does not remove unmanaged package sources or arbitrary machine copies.

The bundled page and tool behavior are unchanged from the local v0.7.0 board. This feature does not
read, import or recommend a legacy `todo.md` as the source of truth.

Needs a Promi that reports `stateDir` through `promi:host-info` and provides the `tools.call` page
capability. A Promi host missing `stateDir` is refused rather than silently using another profile.
The exported `databasePath(stateDir)` helper accepts an explicit absolute directory for tests and
other callers; it performs no I/O and has no default profile.
