# Sidebar pages

A sidebar page is a page bound to one file in Main Chat's folder, listed in the sidebar under Main
Chat. Selecting it opens Main Chat with the page in its canvas, so it is always one click away.

**Good for:** something the user checks often across all their work: a personal task list, a
reading queue, a weekly plan, a dashboard of saved notes.
**Ask Promi:** "Add my task board to the sidebar so I can see it from anywhere."

## How to add one

In `plugin.json` (see [how pages work](promi://plugins/pages.md) for the page itself):

```json
"extensions": {
  "com.promi": {
    "contributions": [
      { "id": "my-tasks", "kind": "sidebarEntry", "title": "My tasks",
        "file": "task-board.json", "entry": "./com.promi/ui/board.html" }
    ]
  }
}
```

- `title` is the sidebar label. `file` is a path relative to Main Chat's folder.
- The same HTML page can serve a [chat panel](promi://plugins/panels.md) and a sidebar page; the page
  does not need to know which one it is.
- The page reads and saves with exactly Main Chat's file access.
- Have the plugin's tools create and update the file when they run in Main Chat (`ctx.cwd` is then
  Main Chat's folder). Until the file exists, the page cannot save.

## Limits

- Bound to Main Chat only; other chats cannot open the page's file through it.
- Like chat panels, it shows the file when opened, after saving, and on Refresh or Reload.
- One self-contained HTML file up to 1 MB, isolated from the network
  ([details](promi://plugins/pages.md#writing-the-page)).
