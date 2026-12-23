# Herdr

Use Herdr when `herdr` cli is available. Every command must use that explicit target or an opaque ID returned by Herdr, and must never rely on the focused/current target. The installed CLI is authoritative; inspect `herdr --help` and the relevant command group before relying on unfamiliar syntax. Do not run bare `herdr`, which opens the interactive UI!

Herdr organizes terminals into workspaces, tabs, and panes. Commands print identifiers and state as
JSON. Treat every returned ID as opaque—never construct one from examples or display order.

## Inspect context

```bash
herdr workspace list
herdr tab list --workspace "$HERDR_WORKSPACE_ID"
herdr pane list --workspace "$HERDR_WORKSPACE_ID"
herdr pane current --current
```

Reuse the current workspace. For persistent work, create or reuse a background tab named
`bg:<short-name>` without changing focus. Use one process per pane and keep related processes in the
same tab. Read IDs from create, split, and list responses.

## Run and observe

Use the installed command help to create a tab or pane without focus, then run the command in the
returned pane. Give the pane a stable label describing the process.

Inspect existing output before waiting:

```bash
herdr pane read <pane-id> --source recent-unwrapped --lines 120
herdr pane get <pane-id>
herdr wait output <pane-id> --match "ready" --timeout 120000
```

Use `pane run` for a complete command followed by Enter, `pane send-text` for text without submission,
and `pane send-keys` for keys such as Enter or Ctrl+C.

## Finish and clean up

Follow the skill's completion workflow: archive useful output, then close finished task panes rather
than retaining stale `bg:*` tabs. Inspect `herdr pane process-info --help`, then use
`herdr pane process-info --pane <pane-id>` and the host process tree to verify the shell has no
foreground work or child jobs. Recheck immediately before `herdr pane close <pane-id>`.
Closing the last pane may remove its tab; list tabs again instead of closing a stale tab ID.
Leave live servers and agents alone, including other panes in the same tab. Do not close the user's
focused pane or tab without explicit permission to change focus.

## Safety

- Keep the user's focus unchanged unless they explicitly ask to switch.
- Target `--current` or an explicit returned ID; never rely on another client's focused pane.
- Inspect a pane before sending input or interrupting it.
- Do not close a pane, tab, workspace, or session you did not create unless explicitly asked.
- Never stop the Herdr server or kill its main process as cleanup for one task.
