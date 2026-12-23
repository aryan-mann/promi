# Security

**Settings → Security** has three parts:

- **Sandbox**: Bash protection and protected GitHub access (stored as the internal `core.sandbox`
  config entry).
- **Policies**: rules checked before each model tool call. Every active policy applies and the
  strictest answer wins. Rules are edited as JSON in a CodeMirror editor
  (`apps/desktop/src/renderer/components/policy-rules-editor/`) that checks them with the same zod
  schemas core uses, and completes and explains fields from `toolPolicyRulesJsonSchema()`, so the
  editor can't drift from what core accepts. Built-in policies open read-only in the same editor.
- **Judge**: the selected classifier, enabled chat-model fallback, deny threshold, and timeout used by plain-text
  judge rules. There is no bundled model selection or automatic replacement.

Chat details has a **Security** section where each policy can follow the global setting, or be on or
off for that chat only. The assistant reaches the same state through `core.security`
([product guide](../packages/core/product-docs/configs/security.md)).

The sandbox and policies do different jobs. The sandbox limits what a running Bash process can
touch: trusted folders only, no host credentials, SSH keys or agent, or stored secrets, including
for child programs. Policies decide whether a call should happen at all from its name and inputs,
for every tool, can ask first, and active judge rules understand intent. Policies can't see what a
script or dependency does once it runs; the sandbox can't tell a harmless `gh` call from `gh pr merge`.
With sandbox protection off, Bash inherits the host home and complete environment unchanged,
including credentials, and has the user's normal filesystem and network access.

## Installation and trust boundary

Missing configuration starts with Bash sandbox protection enabled and protected GitHub access off.
Existing explicit true/false settings are preserved, including old first-run false values; there is
no migration that guesses user intent. Existing partial/unreadable settings already used protected
defaults. Unsupported platforms and sandbox initialization/wrapping failures refuse the command;
there is no automatic unprotected retry. Fix platform prerequisites rather than disabling protection
as a troubleshooting shortcut.

This is a single-user, trusted-host application, not a multi-tenant security boundary. Installed
Node plugins execute with the core's host authority, including filesystem, environment and network
access. Local MCP server processes likewise are not enclosed by the Bash sandbox; remote MCP servers
have the authority of their service credentials. Tool approval does not isolate plugin initialization,
background work or arbitrary implementation code. Install/enable only trusted plugins and servers.

A scratch profile isolates product state, not the OS account, inherited environment or plugin roots.
Tests must also isolate HOME, exclude host credentials and external plugin discovery, and use dummy
data and deterministic providers. Tests are not clean-machine or hostile-code acceptance.

Sandbox-off mode deliberately gives Bash the user's account access and inherited credentials;
policies cannot make it equivalent to sandboxed execution. Network access (including loopback and
private networks) is not a destination allowlist. Credential routes grant destination access, not
approval for every action at that destination. Trusted files can themselves contain secrets, and
scripts can act within granted filesystem/network authority; neither policy checks nor a sandbox
make untrusted instructions or dependencies safe. Browser password opt-out (`PROMI_NO_PASS=1`) is unsafe
for shared/untrusted access; it does not remove the separate Tailnet owner check. Neither local
bearers nor a shared OS account provide tenant isolation. Do not expose the service publicly by
assuming these defaults are an Internet-facing deployment design.

## Shipped policies

| Policy | ID | Kind | Default |
| --- | --- | --- | --- |
| Bash safety | `promi:bash-safety` | Built in, read-only. Pattern deny rules `destructive-deletion`, `disk-wipes`, `pipe-to-shell` | On |
| Safety checks | `decision-checks` (origin `promi:decision-checks`) | Starter, editable. `git-work-loss` (pattern ask), `external-side-effects` and `data-destruction` (judge) | On; matching judge rules require human confirmation without a usable selected judge |

Built-in policies are not stored as rules. Their IDs start with `promi:`, only their active state
and overrides are stored, and their rules come from `BUILT_IN_TOOL_POLICIES` in
`packages/protocol/src/tool-policies.ts`, so pattern fixes ship with updates. Users can't create
`promi:` IDs or reuse a built-in name, and built-ins can't be edited or removed; Duplicate makes an
editable copy. Bash safety never asks: its only escape is turning it off, globally or for a chat.

Starter policies are seeded once per profile. The **Safety checks** starter is recorded as
`decision-checks@1`. Existing seeded copies keep their edits and on/off choices when migrated,
including chat overrides. A conflicting user policy keeps its ID and the existing starter is left
in place. Removing a starter stays removed. Use `reset_decision_checks` to restore the shipped rules.
For new profiles, an ID or name collision uses a suffix such as `decision-checks-2` or `Safety checks (Promi)`.

## Rules

```json
[
  { "id": "pr-comments", "tools": ["bash"],
    "judge": { "text": "Posting comments or reviews on pull requests or issues.", "alwaysConfirm": true } },
  { "id": "email-domain", "tools": ["send_email"], "effect": "deny",
    "when": { "!": { "regex": [{ "var": "args.to" }, "@example\\.com$"] } } },
  { "id": "approved-sender-only", "tools": ["send_email"], "effect": "allow",
    "when": { "===": [{ "var": "args.from" }, "sender@example.com"] } }
]
```

- **Logic rules** have `effect` (`allow`, `ask`, or `deny`) and a required `when`.
- **Pattern rules** are logic rules whose `when` uses `{ "regex": [value, "pattern"] }`. The pattern
  is a literal string of at most 500 characters, compiled case-insensitively when saved; the value is
  converted to a string and clipped to 8,000 characters. A non-string value never matches.
- **Judge rules** have `judge: { text, alwaysConfirm? }` and an optional `when` that narrows when
  they run. Without `when`, they run on every matching call while the judge is active. A judge rule
  on `*` without `when` asks the judge about every tool call; Settings and `upsert_policy` warn about
  the added latency.

Variables are `tool`, `args`, fields beneath `args`, and `command`: the Bash command with line
continuations joined and runs of whitespace collapsed, or null for other tools. Any rule may have a
`description`. Selectors are case-sensitive; `*` matches any string and `?` one character.

Supported operators:

```text
var missing missing_some if == === != !== ! !! or and
> >= < <= max min + - * / % cat substr in merge regex
```

Executable expressions, other custom operators, logging, collection iteration, computed variable
paths, and prototype paths are rejected. Expressions are limited to 1,000 nodes and 20 levels; each
string to 8,000 characters. There can be at most 100 policies, 100 rules per policy, and 100
selectors per rule; the stored document is limited to 256,000 characters. Evaluation rejects
arguments above 10,000 nodes, 40 levels, or about 1 MB of JSON. Evaluation errors deny.

## Decisions

For each call:

1. Find the effective policies: the global active set with the chat's overrides applied (subagents
   use their root chat; automation runs use the global set).
2. Collect the rules whose selectors match the tool name or an alias.
3. Any matching deny stops the call, before the judge or a dialog.
4. Per policy, if allow rules target the tool, one must match, or the call is denied.
5. Collect matching ask rules.
6. If the explicitly selected judge is usable, send every matching judge rule in one judge
   request, one choice question per rule (`rule_1`, …) answering allow, ask, or block. Otherwise
   require human confirmation for every matching judge rule and mark inference as skipped, not
   as an affirmative safety judgment.
7. The strictest answer wins. Ask shows *Allow this tool call?* with **Allow once**, **Deny**, and
   **Deny with a note…**; where nobody can answer (subagents, automation runs, headless calls), ask
   is denied.

The judge sees the tool name, its redacted inputs (or the Bash command), the working folder, and the
user's last three visible messages on the current branch, each redacted and clipped to 1,000
characters, plus a count of earlier ones. It never sees assistant text or tool output. A judge block
below the threshold (default 0.6) becomes ask, and an allow at 0.5 or less becomes ask.

The judge first uses the explicitly selected classifier (`model`). If it is unavailable, it can
use the user's explicitly selected enabled chat model (`fallbackModel`). The fallback returns a
structured choice and confidence within the same timeout and privacy boundary. Either selection can
be left empty. When neither model returns a usable answer, matching rules ask the user, and unattended
calls are refused. A timed-out request, malformed output, or uncertainty never grants approval.
Model-requested settings changes still need human confirmation.

Dry-run outcomes include `skipped: true` and `verdict: "ask"` for rules with unavailable inference,
`judgeSkipped: true` when all judge checks were skipped, and no claimed inference duration for those
rules. A hard deny can also skip inference without requiring a dialog. Unattended checks do not
invoke the judge or invent consent; asks are denied when nobody can answer.

Denials reach the model as, for example: *Denied by 'Bash safety' rule 'pipe-to-shell': matched
`curl … | sh`. If the user wants this to run, they can turn 'Bash safety' off for this chat.*

## Credential routes

`core.credential_routes` defaults to an empty list. Routes are explicit user-created grants;
version-1 single-source migration upgrades only saved routes to `sourceEnvs` and empty `exposeAs`,
without appending bundled destinations. Version-2 saved routes are preserved, including arbitrary
hosts, aliases, and disabled grants. No profile data is purged because it names a particular service.

With protection on, enabled routes resolve host environment credentials in trusted code, carry
values into the one-shot worker over its private pipe, and inject them only for an exact authorized
HTTPS host and normalized path-segment prefix. Redirect destinations are checked again. Named
headers, Bearer, and Basic injection remain available. Masked `exposeAs` aliases cannot be path
scoped. Real values never enter config.json, renderer state, or the sandboxed child environment.

Credential destinations remain in Sandbox Runtime's `network.allowedDomains` because its schema
requires every `injectHosts` destination to be statically reachable. This is a credential-safety
declaration, not the complete network allowlist: `strictAllowlist` remains disabled, and unmatched
destinations are allowed by Promi's typed callback without protected credentials. Sandbox-off Bash
inherits the complete host environment unchanged; credential routes do not protect that mode.

## Tool identity

Rules match a tool's **name**, never its display label.

| Tool | Canonical name | Aliases |
| --- | --- | --- |
| Pi and Promi tools | Their registered name, for example `bash`, `write`, `threads_read` | None |
| Delegated file tools | `promi_read`, `promi_ls`, `promi_grep`, `promi_find`, `promi_write`, `promi_edit` | `read`, `ls`, `grep`, `find`, `write`, `edit` |
| MCP server tools | `mcp__<server>__<tool>` | The adapter's prefixed tool name |
| North catalogue tools (through `north_call_tools`) | Their North name | `north__<name>` |

Every tool call, including ones that `call_tools` or a `codemode` script makes, runs through Pi's
tool-call hook, where Promi's guard runs last. Every MCP server call (the `mcp` proxy, MCP tools,
`mcpScript`, resources, and MCP App requests) also asks the MCP adapter's approval broker. Promi
claims the request only when a rule could object and answers asynchronously; otherwise it abstains
so the adapter's own approval still applies. A direct MCP tool the user just allowed at `tool_call`
is not asked about again at the broker. Calls re-checked after an approval wait (for example,
automation writes) run deny and allow-list rules only.

## Storage and integration

Global policies are one revision-checked document in `security_policy_settings`; per-chat overrides
are rows in `chat_security_overrides`, both in the product SQLite database. On first start, the old
`tool_policy_settings` document is migrated once: its policies are kept (a name that clashes with a
built-in gets " (yours)") and its old default becomes active. The old row is left as it was so an
older Promi still reads it. Forks, handoffs, and derived chats copy their source chat's overrides;
deleting a chat deletes them. Concurrent saves use compare-and-swap and return HTTP 409 when stale.

The authenticated API is:

- `GET /app/state/settings`: includes `security` (`policies`, `builtIns`, effective `judge`).
- `GET|PUT /app/security/policies`: read or replace `{ revision, activePolicyIds, judge, seeded, policies }`.
- `POST /app/security/test`: decide `{ policy? | policyIds? | chatId?, tool, args, userMessages?, cwd? }`
  without running it, including judge rules, and return `{ verdict, reason, outcomes, judgeMs?, judgeSkipped? }`.
- `GET /app/security/classifiers`: supported, allowed, authenticated classifier models the judge
  may use (empty with no available session catalogue).
- `GET|PUT /app/chats/:id/security`: read or replace `{ revision, policies: { [id]: boolean } }`.

`packages/core/src/tool-policies.ts` owns evaluation and storage without depending on Pi;
`security-judge.ts` owns the judge request and registry-based availability helpers; `security.ts`
combines them. `tool-policy-runtime.ts` adapts Pi's tool-call hook, North meta calls, and the MCP
approval broker, and shows the dialog. Subagent runtimes decide through the in-process host in
`security-host.ts`. This is deliberately core-owned, not a packaged plugin.

## Verification

Unit tests cover selectors, the three rule kinds, stacking, explicit judge configuration, inactive
and failed judges, redaction, the shipped patterns (including false positives that must stay
allowed, such as `rm -rf ./build`, `find . -delete`, `dd of=./disk.img`, and `sh ./install.sh`), the
dialog, storage, migration, seeding, chat overrides, and `core.security`. Credential tests use
explicit generic grants and retain protected-sentinel secrecy assertions. The built-core workflow
tests use scripted models and a selected judge with the production loader; run them after integrating
changes. `policy-rules-language.test.ts` covers formatting, validation, completion, and hover.
Settings and Chat details still need a user-driven check in the running app; no app launch is needed
for unit tests or typechecking.
