# CLI partner launch profiles

Read the entry for the requested CLI. Check the installed executable, `--version` and `--help` in the environment that will run it. Resolve only authorized executable paths, and pass arguments as data. These are candidate CLI flags, not permission grants or complete sandbox profiles. Do not start a session if you cannot verify effective containment or if it would need an unapproved settings change.

## Claude Code (`claude` / CC)

- Launch in the verified cwd; `--add-dir` adds scope and is not a cwd switch. `--model opus` expresses an explicit Opus request. A one-shot uses `--print`; if using structured output, check the documented stream `result` and process exit. Prefer interactive when the person needs to approve a specific action.
- Use `--permission-mode plan` for plan/review when suitable; `default` for approval-aware sessions. `acceptEdits` is only for approved edit scope, not Bash or other grants. Verify effective Bash sandbox and built-in file/tool restrictions separately. Print mode can skip trust UI while still loading configuration; check project settings, hooks and MCP. `--bare` has version-specific auth and managed-policy effects; in 2.1.335 it does not use OAuth/keychain. No bypass or fallback model.
- [Permissions](https://code.claude.com/docs/en/permissions) · [CLI options](https://code.claude.com/docs/en/cli-reference)

## Pi (`pi`, Earendil coding agent)

- Launch in the verified cwd with the requested `--model` pattern or configured default. Use `--print --mode json` for finite work, with process exit as completion; use `--no-session` only if no resume is expected. Check model match rather than accepting an unintended fuzzy match.
- `--no-approve` declines project-local trust for the run. Check `--no-extensions`, `--no-skills`, `--no-prompt-templates`, `--no-themes`, and `--no-context-files` when relying only on the supplied inputs. Do not assume `--no-mcp` exists (not advertised by local 0.85.1). Verify that unwanted integrations are excluded before launch.
- For review, use an explicit tool allowlist such as `--tools read,grep,find,ls` where supported; for artifact or checkout edits add only needed tools under an independently enforced filesystem boundary. Pi does not supply an OS sandbox. Tool selection does not enforce directory bounds, and approval flags do not approve individual tool calls. Block if equivalent containment cannot be established.
- [CLI](https://docs.pi.dev/latest/cli) · [Security](https://docs.pi.dev/latest/security)

## Codex (`codex`)

- Set both process cwd and `-C` to the same verified directory; select the requested `--model` when supplied. For one-shot work use `exec --json` and reconcile terminal exit with turn success/failure. If the human must approve an escalation, use a supported interactive path; JSONL from `exec` is not an approval RPC. Do not use unattended bypass flags.
- Select `read-only` for review or authorized `workspace-write` for edits only if effective roots match the task. Stock modes may read broadly; use a version-supported permission profile or outer confinement for explicit read roots. Do not equate `--skip-git-repo-check` with trust. Project trust and `--add-dir` are separate decisions; no unapproved writable roots.
- [CLI](https://developers.openai.com/codex/cli/reference) · [Non-interactive](https://developers.openai.com/codex/noninteractive) · [App Server](https://developers.openai.com/codex/app-server)

## Antigravity (`agy`)

- Use the verified local cwd. Check the resolved project before submitting the task; `--project` chooses a named project, not a directory. Never fall back to a default or remote project. No `--remote-agent`, remote control, or project creation without separate authorization. Use `--model` if requested; `--print` handles a single prompt.
- Explicitly select `--mode plan` for review, or consider `--mode accept-edits` for scoped edits. Do not inherit automatic mode accidentally. `--sandbox` is terminal-command containment, not a guarantee for the whole agent, and may not apply on some hosts. Check enforcement and effective permissions before launch. Never use skip-permissions.
- Prefer one-shot exit with a structured result if supported; otherwise use a documented interactive completion/blocked signal and verify deliverables. `--print-timeout` is a timeout, not success.
- [CLI](https://antigravity.google/docs/cli/reference/) · [Modes](https://antigravity.google/docs/cli/modes/) · [Permissions](https://antigravity.google/docs/permissions/)

## First run and handback

Explain what is blocked (exact directory, trust, missing CLI/model, sign-in, or tool operation). Prefer the real human-owned confirmation UI; never relay credentials. With hc, wait on the returned terminal ID or its scoped event stream, not a global idle indication. Group labels and a receipt identify the run; neither can authorize an action. Verify the artifact paths before presenting them, and clean up only the completed pane.
