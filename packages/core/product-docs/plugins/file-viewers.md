# File viewers

A file viewer is a custom view for a type of file. When the user opens a matching file in the
canvas, Promi shows the plugin's page instead of the text editor, with a button to switch between
them. The page can let the user edit the file and save it.

**Good for:** a table for `.csv`, a chart for a data file, a form for a structured config, a
preview for a custom format.
**Ask Promi:** "Make a file viewer that shows `.csv` files as an editable table."

## How to add one

In `plugin.json` (see [how pages work](promi://plugins/pages.md) for the page itself):

```json
"extensions": {
  "com.promi": {
    "contributions": [
      { "id": "csv-table", "kind": "fileViewer", "title": "Table",
        "fileSuffixes": [".csv", ".tsv"], "entry": "./com.promi/ui/table.html" }
    ]
  }
}
```

- `fileSuffixes` match the end of the file name, ignoring case. When several viewers match, the
  longest suffix wins, so `.tasks.json` beats `.json`.
- `title` labels the switch button.
- The page gets the file through `promi:file` and saves with `promi:save`. It receives `promi:file`
  again whenever the file changes elsewhere, for example when the agent edits it.
- `file.writable` is false for a file this chat can only read; hide or disable saving then.
- `file.truncated` is true when the file was too large to send whole; do not save over a truncated
  file.
- Ctrl+S or Cmd+S clicks the page's Save button by default; see
  [Save shortcut](promi://plugins/pages.md#save-shortcut).

A file viewer needs no code package: `plugin.json` and the HTML page are a complete plugin.

## Limits

- One self-contained HTML file up to 1 MB, isolated from the network ([details](promi://plugins/pages.md#writing-the-page)).
  Libraries must be inlined into the page.
- It sees only the one file it was opened for.
