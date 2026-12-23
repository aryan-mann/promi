# Subagents

Subagents handle bounded delegated work in their own background conversation, without filling this chat's context. Everything goes through one `subagents` tool:

- `kind: "list"` shows the enabled types (their names, when to use each, and what they may do). Pick a type from it rather than assuming one exists. To manage types, use `settings` (`core.subagents`) with the user’s approval.
- `kind: "start"` launches one: `agent` (a type name), `task` (complete, self-contained instructions; the subagent sees nothing else from this chat), and optionally `description`, `workspace`, `folders`, `model` and `temporary_tools`. It returns a readable id such as `scout-1`.
- `kind: "result"` reads a finished subagent's answer.
- `kind: "message"` steers a running subagent now, queues a message after its current step (`queue: true`), or continues a finished one with its history.
- `kind: "stop"` stops it.

`threads` with `kind: "read"` or `"search"` can open a subagent's own conversation by its id when you need more than its result.

## Folder access

A subagent only reaches its working folder plus any extra `folders` you grant, and never more than this chat can reach at the moment of each call. A type's `folders` setting caps it at read or read-write. Grant the fewest folders at the lowest access that works; to share one file, grant its folder or copy the file into the workspace. Some types require a `workspace`, and some allow only one running subagent per workspace.

Subagents cannot run Bash, ask the user anything, or start other subagents.

## Giving subagents safe tools

When a subagent needs execution or structured access beyond file operations, prefer a narrow temporary tool over broad writable folders. Start and approve the server from this chat, then share it on `start`:

```json
{
  "kind": "start",
  "agent": "worker",
  "task": "…",
  "workspace": "/approved/work/out",
  "temporary_tools": [{ "name": "safe-reader", "config": { "roots": ["/approved/work/sample-a"] } }]
}
```

Per-subagent `config` is set by this chat and cannot be changed by the subagent. See [Temporary tools](promi://temporary-tools.md) for lifecycle, approval and server responsibilities.

## Coordinating delegated work

Subagents run in the background and do not start a new turn here when they finish. When you need their results now, `wait({"kind":"subagents"})`, then read each with `subagents` `kind: "result"`.

For parallel work, give each writable subagent its own workspace and result paths so they cannot race. Keep selection, deduplication, integration and permission decisions in this chat unless the user explicitly delegates them.
