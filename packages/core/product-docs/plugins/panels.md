# Chat panels

A chat panel is a page bound to one file in the chat's folder, such as a task board or a reading list.
The user opens it from the canvas **+** menu. Linked to the plugin's tools, it also gets an
**Open <title>** button on each of their calls in the transcript, so the user can see what the tool
changed.

**Good for:** a visible, editable view of state the plugin's tools keep: tasks, lists, checklists,
notes, a project status.
**Ask Promi:** "Build a task board plugin with tools to add and finish tasks and a panel to see the
board."

## How to add one

In `plugin.json` (see [how pages work](promi://plugins/pages.md) for the page itself):

```json
"extensions": {
  "com.promi": {
    "package": "./com.promi/tools",
    "contributions": [
      { "id": "board", "kind": "threadPanel", "title": "Task board",
        "file": "task-board.json", "entry": "./com.promi/ui/board.html",
        "tools": ["task_board_add", "task_board_list", "task_board_done"] }
    ]
  }
}
```

- `file` is a path relative to the chat's folder, without `.` or `..` parts. Each chat has its own
  copy, because each chat has its own folder.
- `tools` (optional) lists the plugin's [tools](promi://plugins/tools.md) whose calls get the
  **Open** button. Have those tools read and write the same `file` in `ctx.cwd`.
- When the file does not exist yet, the page receives `promi:absent`; show an empty state such as
  "No tasks yet". Saving is refused until a tool creates the file.
- The panel shows the file as it was when it opened, after it saves, and when the user presses
  Refresh or Reload; it is not updated live while the agent works.
- The panel header has a full-screen button; Escape exits. The page keeps running, so a page needs
  nothing to support it beyond a layout that fills the window.
- A panel whose data is not a text file (for example a SQLite database) can skip `file.read` and
  call the plugin's tools instead ([calling tools](promi://plugins/pages.md#calling-tools-from-a-page)).

A typical plugin pairs the panel with tools, a [skill](promi://plugins/skills.md) that names the
tools, and perhaps a [setting](promi://plugins/settings.md).

## References

Add `references` to a `threadPanel` to let people find entries by typing `@` in chat.
For example, a directory can offer:

```json
{
  "kind": "threadPanel", "id": "directory", "title": "Directory",
  "entry": "./com.promi/directory.html", "file": "directory.json",
  "permissions": { "capabilities": [], "reason": "Show a static example directory." },
  "references": {
    "scheme": "person",
    "items": [
      { "id": "will", "label": "Person Name", "description": "Design review contact" }
    ]
  }
}
```

Type `@wil` or `@"Person Na`, then choose the suggestion to insert
`[Person Name](person://will)`. Nothing is sent until you send the message. Promi can
write the same Markdown link. In a chat with a canvas, clicking it previews the declared
entry and shows **Open Directory**. Only that button opens the panel, with the usual
[page access](promi://plugins/pages.md#requested-page-access). The panel receives no
link parameters, draft or special permission.

- Choose one custom scheme per panel: 2–32 lowercase ASCII letters, digits or hyphens,
  starting with a letter. Host and browser schemes are reserved. Use stable, case-sensitive
  IDs (1–96 ASCII letters, digits, `_` or `-`, starting with a letter or digit).
- Declare 1–100 unique entries with a plain single-line label (up to 100 characters)
  and optional description (up to 240). Use only non-sensitive public examples or data:
  this list is shared across chats, not a private lookup. Only the label and link go into
  the draft. Search matches label, destination or description locally.
- Explicitly enable a third-party plugin; `defaultEnabled` alone cannot claim a scheme.
  Missing entries, disabled panels and schemes claimed by multiple eligible panels
  render as text, not external links. Old messages resolve against the current list.

## Limits

- One file per panel, in the chat's own folder. For a page shared across chats, use a
  [sidebar page](promi://plugins/sidebar-pages.md).
- One self-contained HTML file up to 1 MB, isolated from the network
  ([details](promi://plugins/pages.md#writing-the-page)).
