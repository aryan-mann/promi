---
name: background-processes
title: Background processes
description: Runs and observes persistent work through an available terminal process manager. Use when a process is expected to take longer than three minutes, runs until stopped, or has useful live progress or logs.
source: built-in
core: true
---

# Background processes

Decide before launch. Use a background process when work is expected to take more than three minutes,
will run until stopped, or has useful live progress or logs. Keep short, quiet commands in the current
shell.

Assume manager commands run through ordinary host Bash with the user's terminal permissions.

## Choose one process manager

Use the first operational manager in this order:

1. If `hc` is installed and `hc ls` succeeds, read [hc](references/hc.md) and use hc.
2. Otherwise, if `herdr` is installed and either `HERDR_ENV=1` or the user explicitly names a Herdr
   session, tab, or pane to control, read [Herdr](references/herdr.md) and use Herdr. Outside Herdr,
   every control command must target that explicit name or an opaque ID returned by Herdr; never use
   the focused/current target implicitly.
3. Otherwise, if `zellij` is installed and the shell is inside Zellij or a suitable live session can
   be reused, read [Zellij](references/zellij.md) and use Zellij.
4. Otherwise, if `tmux` is installed, read [tmux](references/tmux.md) and use tmux.
5. If none is available, explain that persistent background work is unavailable.

Do not mix managers for one task. Inspect existing sessions before creating one, reuse a clearly
matching session, and choose a stable, descriptive name.

## Workflow

1. Select the manager before launching anything and read its reference completely.
2. Create or reuse a background session without taking the user's focus.
3. Give each related process a readable tab, window, or pane name and run it in the requested working
   directory.
4. For a server, wait only for a readiness or failure signal, report its URL or status, and leave it
   running. For long finite work, return control after launch rather than blocking the conversation.
5. Use the selected manager to read later output and send input or an interrupt.
6. When a shared task exists, record the manager, session, and process identifiers in its `plan.md`.

## Finish and clean up

Do not leave background jobs or their tabs hanging. Be careful about this: every terminal, tab,
window, pane or session you create, and every process you start in one, must end up closed,
unless it is a server the user asked to keep running, or it is still doing work you will collect.

- Close each one as soon as it is no longer needed, not at the end of the conversation. With hc, run
  `hc kill <t>` and then `hc rm <t>`; with the other managers, close the pane, tab or window you
  created.
- A finished command still leaves its tab behind. Close finished tabs too; scrollback is not a
  reason to keep them (save useful output first, as below).
- Keep a running list of what you created. Before reporting the task done, check the manager's
  list (for example `hc ls` and `hc ls --all`), confirm each item is closed or deliberately kept,
  and remove anything of yours that is left over.
- Tell the user about anything you leave running, why, and how to stop it.

Collect the result and finish cleanup before marking the task complete. If finite work continues
beyond the current turn, arrange a supported `wait` check-in to collect its result and clean up;
do not abandon its terminal after launch.

When a one-off job finishes or fails, save useful output and the result to its task artifacts, then
close the panes created for that job and any now-empty task tabs, windows, or sessions. Do not leave
completed background terminals behind merely to preserve scrollback. If no shared task exists, save
useful output under a descriptive subdirectory of `$PROMI_ARTIFACTS_DIR` before closing.

Before closing, inspect live process information and check for both foreground work and shell child
jobs. A shell prompt, tab label, or agent status alone does not prove a pane is idle. Recheck immediately
before closure; preserve active agents, persistent servers, and any pane whose state is uncertain.
In a mixed tab, close only finished panes, not the whole tab. Do not change the user's focus.

Only stop, close, or delete manager resources created for this work unless the user explicitly asks
otherwise. Never stop the terminal manager or the pane hosting the current Promi instance. Record
saved output and completed cleanup in the task plan when one exists.
