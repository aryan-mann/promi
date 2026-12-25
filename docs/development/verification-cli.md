# Full verification in a shared checkout

Follow [verification and approval boundaries](verification.md). From the repository root:

1. Review local changes, including untracked files. `pnpm verify --full --plan` shows the
   source digest and commands. **Everything** in the working candidate counts, not just your
   edits or the staged changes. Keep private files out of the candidate.
2. When authorized, use the background-processes skill for `pnpm verify --full`. The command
   runs in the foreground of that terminal. `pnpm verify --status` is observational, not a
   pass/fail exit code. It shows the latest edit and full attempts separately. The full run
   may take several minutes and download locked dependencies.
3. Before an authorized push, check `--status` again on the commit to push. Require **matches
   HEAD** and a **reusable** full pass together. If another edit landed or the commit only
   contains part of the candidate, the result doesn't establish that commit's gate. Never
   discard or stage unrelated work to get a match. This CLI doesn't push, authorize a launch,
   cover the CI platform matrix or replace [release review](release-verification.md).

## What runs

The CLI reads Git's file list without staging. It copies actual working bytes and executable
bits (tracked plus non-ignored untracked, minus deletions) into a fresh plain directory,
not a worktree. It rejects conflicts, links, special files and common private filenames;
this isn't a secret scanner. No checkout installation or local profiles are copied.

Strict notices, public links, Pi policy, installer syntax and focused CLI/link tests run before
`pnpm install --frozen-lockfile`. Installation uses a private project virtual store, isolated
linker and clone-or-copy imports. The pnpm content store can be reused. The checks run with
an allowlisted environment, temporary home and no provider credentials or ambient test filters.
This is dependency and profile isolation, **not** an OS or network sandbox.

`pnpm typecheck` must pass before `pnpm test:full`. The full run builds the core once,
then uses a single Vitest pool for units and isolated workflows. The real scheduled wake,
supervisor and retention cases start early so their waits overlap other tests. Keep the
full test inventory equal to the union of the standalone unit and workflow suites.

A nonzero exit, interruption or source
drift fails the check. Output streams to the terminal. The CLI removes its own temporary tree
and keeps only the latest results under `git rev-parse --git-path promi-verify` (one JSON file
per mode). A matching successful full run is reused only with all expected steps in order,
the same source hash and matching local environment fingerprint (tool versions and binaries,
platform, machine, parallelism, file creation mask, command plan and effective environment). Edit results are
never reused. If the external execution boundary changes, e.g. a different OS sandbox not
visible to the command, don't rely on an old result: move the inactive `full.json` aside.

A lock prevents two simultaneous runs of the same mode. After a hard kill, confirm the owner
and children have stopped before removing that specific orphan lock or scratch directory.
Never clear locks merely because progress is slow or clean temporary directories by wildcard.
