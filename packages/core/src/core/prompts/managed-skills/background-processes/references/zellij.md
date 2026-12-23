# Zellij

The installed CLI is authoritative; inspect `zellij --help` and the relevant subcommand help before
relying on unfamiliar syntax.

Zellij is operational for unattended work when the shell is already inside Zellij or a suitable
live session can be reused. A binary alone is not enough: creating a new Zellij session requires a
terminal attachment. If no session is usable, fall back to tmux.

## Inspect and select

```bash
command -v zellij
zellij list-sessions
```

Reuse a clearly matching session. Target it explicitly with `zellij --session <name> ...`; do not
rely on whichever client is focused.

## Run and observe

Create a named tab for the task and run each related process in a named pane with the requested
working directory. Inspect the relevant action help before launching:

```bash
zellij action new-tab --help
zellij run --help
zellij action dump-screen --help
```

Capture output with `zellij --session <name> action dump-screen`; include `--full` when scrollback is
needed and `--pane-id` when the session has multiple panes. Use explicit action commands for later
input, interrupts, pane closure, and tab closure.

## Safety

- Do not attach or change the user's focused tab.
- Inspect session and pane identifiers before mutating anything.
- Do not close unrelated panes or kill a session you did not create unless explicitly asked.
- Follow the skill's completion workflow: save useful output, verify with live process information
  that no foreground work or shell child jobs remain, then close finished task panes and empty tabs.
  Recheck before closure; keep running servers, agents, uncertain panes, and the user's focused tab.
