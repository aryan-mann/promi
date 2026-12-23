# CSV and TSV table editor

Status: v1 built in; later work listed at the end

## Goal

Open `.csv` and `.tsv` files in the canvas as an editable table, the way Markdown files open in the
built-in CodeMirror editor. It is part of the renderer, not a plugin. Saving must never surprise the
user: an unchanged file saves byte for byte, and an edited file keeps its delimiter, quoting style,
line endings, BOM and final newline.

## Pieces

All renderer code lives in `apps/desktop/src/renderer/canvas/`.

| File | Role |
|---|---|
| `table-editor/table-files.ts` | `delimitedKind(path)`. Tiny, so `FileCanvas` can route without loading the parser. |
| `table-editor/delimited-text.ts` | Papa Parse (MIT) reads the text; a small custom serializer writes it. |
| `table-editor/table-model.ts` | Pure reducer: document rows, view (header, sort, filter), undo and redo. |
| `table-editor/table-commands.ts` | Row and column commands against the grid selection. |
| `table-editor/TableGrid.tsx` | Glide Data Grid (MIT) wrapper: cells, editing, paste, resize, reorder. |
| `table-editor/TableToolbar.tsx` | Undo, Rows and Columns menus, header toggle, sort chip, filter, row count, right-click menu. |
| `table-editor/grid-theme.ts` | Reads Promi's colour and font tokens into Glide's theme; follows light and dark. |
| `table-editor/text-edits.ts` | Works out the changed parts of the text for a save (line-based Myers diff). |
| `TableDocumentCanvas.tsx` | Save, revision check, conflict, drafts, table and text toggle. Lazy-loaded. |

`FileCanvas.tsx` sends CSV and TSV files to `TableDocumentCanvas`. The **Show as text** button swaps
in the ordinary `DocumentCanvas`, and unsaved edits move across as serialized text, so nothing is lost
either way.

## Round trip

- Papa Parse runs in step mode, so each row keeps its exact source text (`source`), including quotes,
  spacing and its line ending.
- Saving writes an unchanged row as its source text. An edited row reuses each unchanged field's
  original spelling, and quotes a new or changed field only when it needs it (or when the file quotes
  every field).
- The file's main line ending, BOM and final newline (or lack of one) are kept. New rows use the
  main line ending.
- Rows with broken quotes are counted and shown in a notice. They round-trip unchanged until edited.
- The delimiter comes from the extension (`.tsv` is tab) or, for `.csv`, from scoring `,`, tab, `;`
  and `|` over the first 50 rows. Papa's own guess is unreliable for one-column or ambiguous files.

## Editing model

- Every change is a reducer action, so undo and redo cover cell edits, paste, row and column
  inserts, deletes and moves, **Apply to file** and **Discard changes**. History holds 200 steps.
- Sort and filter are view only. They never enter history or mark the file edited. **Apply to file**
  reorders the rows in the file to match the current sort, as one undoable step.
- The header toggle chooses whether the first line names the columns. Without it, columns are A, B,
  C, and the first line is ordinary data.
- Paste takes a rectangular block (Glide reads TSV or an HTML table from the clipboard) and adds rows
  when it runs past the end. Copy puts TSV and HTML on the clipboard, so spreadsheets accept it.

## Saving and conflicts

The canvas follows the Markdown editor. Save sends the revision (SHA-256 of the bytes) the edits
started from. If the file changed elsewhere, core refuses the save and the canvas shows **Load latest**
or **Keep my version**.

A save sends only what changed: `textEdits` compares the text as last read with the new text and
posts the changed ranges to `POST /app/sessions/:id/files/patch` (`patchSessionFile`), with the
revision and the expected length. Core applies them to the file as it is on disk only when the
revision still matches, refuses edits that overlap, run past the end or split a character, and
answers with the new revision and size but not the text, which the canvas already has. A few edits
anywhere in the file send a few lines; when more than about 1,000 lines move (for example after
**Apply to file**), it sends one edit covering the changed middle, which can be most of the file. While the table has no unsaved edits, it follows the file on disk as it changes.
Unsaved tables survive switching chats and reloads through `SessionDraftStore`
(`promi-canvas-table-drafts`); undo history stays in memory. Drafts over 1M characters would not fit
in session storage, so they stay in memory only: they survive closing the tab, and an in-app refresh
stops and asks for them to be saved or discarded first.

Undo keeps up to 200 steps, and also drops the oldest once the steps hold 4 million row references
together (`MAX_HISTORY_ROWS`). Cell edits are small, but a structural step (insert, delete, move,
apply sort) keeps the previous row list, so a 450k-row table keeps about eight of those.

## Limits

CSV and TSV files have their own limit, `MAX_CANVAS_TABLE_FILE_BYTES` (25 MB), for both reading and
saving. `canvasFileLimits(path)` in `@promi/protocol` gives each path's read and edit bounds, and core
checks them on read and on save. Other text files keep 1 MB for editing and 20 MB for preview.

- Up to 25 MB: editable table.
- Over 25 MB: core sends the first 25 MB only, so the file shows as text, never as a table that
  would save shorter.
- The text view of a table over 1 MB shows only its first 1 MB, read only, because a text box or
  highlighted view of many megabytes freezes the page. Table edits stay in the table.
- Tables over 1 MB do not follow outside changes (the 4-second poll and focus refetch), to avoid
  re-reading and re-parsing many megabytes. Refresh reloads them, and saving still catches a
  conflicting change through the revision check.
- The write request body cap in `websocket-listener.ts` is sized from the table limit, since JSON
  escaping can grow the text up to six times.

Measured in a scratch profile (Vite dev build, headless Chromium):

| Case | Result |
|---|---|
| Parse 50k rows × 5 columns | 18–25 ms |
| Open 50k-row file, click to grid | ~400 ms (first open also loads the lazy chunk) |
| Scroll 50k rows | p50 and p95 16.7 ms per frame (60 fps) |
| Filter 50k rows | ~30 ms to the next frame |
| Sort 50k rows | ~230 ms including menu clicks |
| Save after one edit, 50k rows | ~110 ms; only the edited line changes |
| Open 24 MB, 456k rows × 6 columns | ~1.4 s click to grid (one ~550 ms parse task); heap ~200 MB |
| Scroll 456k rows | p95 16.8 ms per frame |
| Edit a cell, 456k rows | 50–250 ms; undo ~200 ms |
| Filter / sort 456k rows | ~250 ms / ~900 ms |
| Insert a row, 456k rows | ~600 ms |
| Save 24 MB | ~0.3–0.4 s after a few edits (was ~1.5 s sending the whole file each way); only the edited lines change |
| Text view of 24 MB | ~360 ms (first 1 MB, read only) |

## Look

- Colours come from Promi's tokens, read as computed colours (`grid-theme.ts`). The header and row
  numbers use a 4% mix of text into the background, so they sit a shade off the cells in both
  themes; row lines are lighter than column lines.
- Every other row has a faint stripe (a 2.5% mix). Mixed colours compute as `color(srgb …)`, which
  Glide's colour blending cannot parse, so `grid-theme.ts` reads each one back from a pixel as `rgba()`.
- Columns whose sampled values are all numbers are right-aligned, title included (Glide aligns only
  cells, so `TableGrid` draws those titles itself).
- A short table ends at its last row instead of ruling empty lines to the bottom of the pane.
- Widths are estimated from the first 100 rows, rounded to 16 px so typing does not jitter them.

## Glide Data Grid notes

- Pinned to 6.0.3, the latest stable release. 6.0.4 is still alpha.
- Its peer range stops at React 18. `pnpm-workspace.yaml` allows React 19 for Glide only. Remove the
  rule once a stable release declares React 19.
- `patches/@glideapps__glide-data-grid@6.0.3.patch` imports the cell overlay editor statically. As
  shipped it is `React.lazy`, and the first keystroke typed into a cell is lost while it loads.
- The overlay editor renders into a `#portal` element, which `TableGrid` creates on demand.
- `onColumnResize` reports column indexes including the row-marker column, so widths are keyed by
  column id instead.

## Later

- **JSONL.** Show one object per row, with columns from the union of keys. Saving must keep key order
  and untouched lines exactly, and nested values need a cell editor of their own, so it is a separate
  model rather than a delimiter option.
- **Column types.** Infer number, date and boolean per column for alignment, sorting and validation,
  without changing how values are written. Sorting already orders numbers numerically.
- **Search.** Find and replace across cells, with matches highlighted in the grid. Glide has a search
  overlay that is turned off for now (`keybindings.search: false`).
- **Larger tables.** Beyond 25 MB, parsing in a worker and sending only changed rows to core would
  keep the page responsive and the request small.
- **Remember view settings** per file: header toggle, column widths, sort and filter.
- Upgrade Glide when a stable release declares React 19, then drop the peer rule and, if fixed
  upstream, the patch.
