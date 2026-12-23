# Security

Describe `core.security` to see active policies and the judge settings. Use `set_judge` to change
the classifier, fallback chat model, threshold, or timeout. Use `reset_decision_checks` to restore
Promi's Safety checks starter. Both changes require the user's approval. Manage sandbox protection,
policies and chat overrides in Security settings.

## Sandbox and policies do different jobs

The sandbox limits what a running Bash command can touch: only trusted folders, and no host
credentials, SSH keys or agent, or Promi's stored secrets. It also covers programs that commands
start. These access restrictions are separate from the model's interpretation of a command.

Policies decide whether a call should happen at all, from its tool name and inputs. They apply to
every tool, not just Bash, can ask the user first, and an active judge can understand intent. They
catch things the sandbox allows, such as merging a pull request, publishing a package, or deleting
work inside a trusted folder. Policies do not replace sandbox protection.

With the sandbox on, Bash is limited to trusted filesystem roots. Existing absolute directories on
Promi's launch-time `PATH` are included read-only. Outbound network requests are allowed. The
sandbox is not a remote VM or a boundary for hostile binaries. Protected GitHub authentication
uses trusted TLS request handling; commands never see the real token, Git over HTTPS works, and
Git over SSH does not. Changing the sandbox aborts active Bash work. For non-GitHub destinations,
see [credential routes](promi://configs/credentials.md), which start empty and are user-created.
Credential values never reach the renderer.

New settings start with Bash protection on and credential access off. Existing explicit choices
are preserved. If protection is unsupported or setup fails, the command is refused, never retried
without protection. With protection off, Bash inherits the host home and complete environment,
including credentials, and has the user's normal filesystem and network access.

Installed Node plugins and local MCP servers run with host authority, outside the Bash sandbox.
Only trust code and servers you are willing to give that authority; policy checks on tool calls
do not isolate their implementation or background activity.

## How a call is decided

Each rule lists `tools` (names, `*` and `?` wildcards) and is one of three kinds:

- **Logic**: `{ "effect": "allow" | "ask" | "deny", "when": <JSON Logic> }`. Variables are `tool`,
  `args`, `args.<path>`, and `command` (the Bash command with line continuations and extra spaces
  removed; null for other tools).
- **Pattern**: a logic rule using `{ "regex": [value, "literal pattern"] }`, case-insensitive. The
  pattern is at most 500 characters and must compile; the value is clipped to 8,000 characters.
- **Judge**: `{ "judge": { "text": "plain-language description", "alwaysConfirm"?: true } }`, with an
  optional `when`. The selected judge model decides whether the call does what the text describes,
  using the tool name, its inputs (or command), the working folder, and the user's last three
  messages. It never sees assistant text or tool output. `alwaysConfirm` asks even when the user
  requested it, while the judge is active.

The strictest answer wins. A matching deny stops the call. In a policy with allow rules, a call to
a matching tool must match one of them. Otherwise any ask, or an active judge rule that thinks the
call needs confirmation, shows the user an *Allow this tool call?* dialog. When nobody can answer —
in subagents and automation runs — an ask is denied.

## Judge availability

The judge tries the user's selected classifier first. When that classifier is unavailable, it can
use the enabled chat model the user picked as a fallback. Both choices are optional. The model sees
the redacted tool call and recent user messages. If neither model can decide in time, Promi asks
the user. When no one can answer, the call is refused. Discovery shows which models are available.

## Shipped policies

- **Bash safety** (`promi:bash-safety`) is built in and read-only. It denies destructive deletion
  (such as `rm -rf ~`), disk wipes, and piping downloads into a shell, before any judge or dialog.
  It can be turned off globally in Settings or for one chat, but not edited or removed.
- **Safety checks** is a starter policy the user can edit, turn off, or delete. It asks before Git
  commands that can lose work, and uses the selected judge for external side effects and data
  destruction. Without a usable selected judge, matching calls require human confirmation.
  Discover its stored ID and reset operation through `core.security`; saved policy names and
  identities are preserved across upgrades.

## Per-chat overrides

`set_chat_policy` sets a policy to `on`, `off`, or `inherit` for this chat, or for another chat when
given `chatId`. Forks and handoffs start with their source chat's overrides. Subagents follow
their root chat.

## Operations

Reads include `get`, `read_policy` (one policy's rules), and `test` (decide a pretend call without
running it, optionally with pretend user messages and specific policies). Use live discovery for
mutations, schemas, and revisions. Every model-requested mutation is confirmed by the user and
revision-checked. Prefer `test` before changing a rule when the effect is uncertain.
