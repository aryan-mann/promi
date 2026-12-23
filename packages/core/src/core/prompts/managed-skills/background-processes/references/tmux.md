# tmux

Use tmux as the detached fallback. Check `tmux -V` and `tmux list-commands` when installed syntax is
uncertain.

## Inspect and select

```bash
command -v tmux
tmux list-sessions
tmux list-windows -a
tmux list-panes -a -F '#{session_name}:#{window_index}.#{pane_index} #{pane_title} #{pane_current_command}'
```

Use a stable `promi-<task>` session name. Reuse a clearly matching session; otherwise create a new
detached one without attaching or taking focus.

## Start work

```bash
tmux new-session -d -s <session> -n <window> -c <cwd> '<command>'
tmux new-window -d -t <session> -n <window> -c <cwd> '<command>'
```

Use one long-lived process per pane or window. Quote commands carefully and always target the exact
session, window, and pane returned by tmux.

## Observe and control

```bash
tmux capture-pane -p -S -200 -t <session>:<window>.<pane>
tmux send-keys -t <session>:<window>.<pane> C-c
tmux send-keys -t <session>:<window>.<pane> '<text>' Enter
```

Read output before waiting or sending input. To stop work, send an interrupt and inspect output
before closing the pane or session. Never kill or repurpose a session you did not create unless the
user explicitly asks. Follow the skill's completion workflow: save useful output with `capture-pane`,
verify with live process information that no foreground work or shell child jobs remain, then close
finished task panes and any now-empty task windows or sessions. Recheck before closure; preserve
running servers, agents, uncertain panes, and the user's focused window.
