# CSV table plugin

A Promi plugin with one file viewer and nothing else: `.csv` files open as an editable table in the
canvas. It uses only public contracts and needs no build step.

- `plugin.json` declares one `fileViewer` contribution in `extensions["com.promi"]`.
- `com.promi/ui/table.html` is the whole viewer. It receives the file through the file viewer bridge, lets you
  edit cells, and asks Promi to save with the revision it was given. If the file changed elsewhere,
  Promi refuses the save and the page says so; **Reload** shows the current file.
- The toolbar button in the canvas switches between the table and the text editor.

To try it, copy this folder somewhere trusted (for example the workspace) and ask a chat:
"Prepare and activate the plugin in ~/.agents/workspace/csv-table-plugin." Then open any `.csv`
file. See promi://plugins/file-viewers.md.

Promi's end-to-end tests copy this folder outside the repository, activate it, update it and disable
it, and check what Promi offers each time.
