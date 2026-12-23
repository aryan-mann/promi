# hc

`hc` runs programs in terminals that stay alive after the command that started them returns. Each
terminal has a short address such as `t7r`, and an optional unique name. Run `hc --help` or
`hc <command> --help` for exact options.

## Inspect before starting

- `hc ls --json` lists live terminals with address, name, working directory, program and status.
  Reuse a live terminal that already runs the requested server instead of starting a duplicate.
- `hc get <t>` shows one terminal; `hc read <t>` prints its screen and history.

## Start

- `hc run --bg --name <name> --cwd <dir> <command>` starts work and returns at once. Use a stable,
  descriptive name (1–32 of `a-z 0-9 - _`), unique among live terminals.
- By default a terminal ends when the program that started it ends. Add `--no-parent
  --outlive-parent` only for a server the user wants kept after this conversation; otherwise let it
  stay tied to this work.
- `hc run <command>` without `--bg` runs it and waits like a shell; use it for finite work you will
  wait on now. `--timeout <seconds>` makes the wait check in and leave the work running.
- `hc exec <command>` runs a short command and prints exactly its output, with no lasting terminal.

## Observe and control

- `hc wait <t>` waits until it stops working; `hc wait <t> --output <text>` waits for a readiness
  line. Use these instead of `sleep` loops.
- `hc read <t>` reads output later. `hc send <t> <text>` pastes text and presses Enter;
  `hc keys <t> ctrl+c` presses keys; `hc interrupt <t>` presses the stop key and reports the result.

## Shut down

- `hc kill <t>` ends a terminal's program; `hc rm <t>` removes a finished terminal. Do both for
  terminals this work created once they are no longer needed.
- Never kill a terminal you did not create, a terminal running another agent, or the terminal hosting
  the current Promi instance.
