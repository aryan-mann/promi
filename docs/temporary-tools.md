# Temporary tools

A regular chat can start a **temporary tool**: a local MCP server that the chat starts once, calls
itself, and shares with the subagents it launches. It is meant for orchestration code that owns
shared state for a fan-out, for example one evaluation server that enforces run budgets and a
global concurrency limit for twenty sample-owner Workers. Promi supervises the process and
identities; everything else belongs to the server.

## Model surface

Regular chats get one Pinned tool, `temporary_tools`:

| `op` | Effect |
| --- | --- |
| `start {name, command, on_change?}` | Pin, ask for approval on first registration, launch, and wait for MCP `initialize` + `tools/list` |
| `call {name, tool, config}` | Call one server tool as the chat (`caller_id: "parent"`) |
| `list {name?}` | Servers, status, version hash, subagent session count, log path, and every tool's input schema |
| `stop {name}` | Stop the server and forget its registration |
| `restart {name}` | Explicitly restart the registered command, adopting changed pinned files without another prompt |

`subagent_call({ ..., temporary_tools: [{ name, config? }] })` shares running servers with a
subagent of any kind. The child gets its own `temporary_tools` registration, with only `list` and
`call`, `name` restricted to its grant, and a description generated from the granted servers' tool
lists. Every call carries the child's own identity. `config` is an optional JSON object of at most
32 KiB and depth 20. It is immutable for the grant, injected by Promi under MCP request
`_meta["com.promi/temporary-tool-config"]`, and never merged into or overridable through
model-authored tool arguments. It is configuration, not a secret; inherited parent context may
still disclose the original `subagent_call` arguments.

A configurable server exposes the fixed MCP resource `promi://temporary-tool/config`. During
`subagent_call`, Promi reads that resource with the proposed config in `_meta`; the server validates
and normalizes its own semantics. The Worker is launched only after that read succeeds. If the
resource is absent, only omitted or strictly empty config is accepted. The grant is validated (and
a stopped server restarted) before either foreground or background launch reports success, so an
unknown server or invalid config fails `subagent_call` rather than failing inside the child.

The child and main-chat tool lists stay stable while servers start and stop, so starting a server
never invalidates the main chat's prompt cache.

## Lifecycle and trust

- **Scope.** Servers belong to the chat that started them. Subagents can use them but never start
  them. Deleting the chat stops them and removes their registrations.
- **Identity.** A server's identity is its name, command, working directory (the chat's), and a
  version hash over the argv plus every argument that names a local file and that file's sibling
  `.lock` (for example from `uv lock --script`). Executables on `PATH` and other local dependencies are not
  hashed.
- **Approval.** The first registration of a server name is approved in the renderer. Explicitly
  replacing that registration with `start` or adopting changed pinned files with `restart` asks
  nothing further. A changed version is never started implicitly.
- **Version changes.** `start` with a different definition while the old one is running is refused
  unless `on_change` is `drain` (wait until its subagent sessions end) or `replace` (stop it now).
- **Environment.** The server inherits the core's environment, including credentials, and runs
  outside the Bash sandbox. `start` and `restart` are therefore refused while sandbox protection is
  enabled.
- **Stopping.** Servers run in their own process group. A server with no calls for **120 minutes**
  stops automatically (never while a call is in flight). Its registration stays, so the next call
  or subagent grant restarts the same explicitly started version without a prompt; an explicit `stop` is
  optional cleanup that also forgets the registration. Core shutdown (SIGTERM/SIGINT) stops every
  server; registrations persist in the profile's `temporary-tools/` directory so they restart
  lazily on next use. A SIGKILLed core cannot clean up its servers.
- **Subagent sessions** are released when a subagent's run ends: Promi closes its MCP session and
  revokes its token. A resumed subagent gets a fresh token on its next call, with the same
  `caller_id` and recorded immutable grant config.
- **Per-child config** may narrow the capability registered when the server started, but must never
  expand it. For example, a JSON reader started with an approved `/samples` ceiling may accept a
  child root under `/samples`; it must reject `/etc` even if that path appears in config.
- **Calls** are never retried automatically, since a failed call may already have had side
  effects. A call without result or progress for 30 minutes times out; progress resets that clock.
  Output is truncated like Bash.

## Server contract

Promi launches `command` from the chat's working directory with:

| Variable | Meaning |
| --- | --- |
| `PROMI_MCP_PORT` | Listen on `127.0.0.1:$PROMI_MCP_PORT`, path `/mcp`, MCP Streamable HTTP |
| `PROMI_CALLERS_FILE` | JSON object keyed by opaque token: `{caller_id, agent_type, workspace, parent_chat_id}` |
| `PROMI_TOOL_STATE_DIR` | Durable per-server directory that survives restarts |

A server must:

1. Reject any request whose `X-Promi-Token` header is not a key of the callers file with HTTP 401.
   Re-read the file per request: Promi adds tokens as subagents start and removes them as they end.
2. Enforce budgets, concurrency, and per-agent rules itself, keyed by `caller_id` (`parent` for the
   chat, otherwise the parent-chosen `subagent_call` id). Assignments and instructions belong in the
   subagent prompt.
3. Stop in-flight work when a caller cancels **or its MCP session closes**. When a subagent ends or
   is killed, Promi closes its session; work that keeps running would keep spending resources.
4. Validate server-wide configuration (for example API keys) at startup and exit with a message,
   so `start` fails before any subagent is launched. To accept per-child config, expose
   `promi://temporary-tool/config`; read the proposed object from the namespaced request `_meta`,
   validate all semantic constraints, and return an ordinary resource result only on success.
   Actual tool handlers read and enforce the same request metadata on every call. Do not inspect
   caller IDs to select configuration.
5. Keep anything that must survive a restart in `PROMI_TOOL_STATE_DIR`; in-memory state is lost.

Python with FastMCP (run via `uv run --script` and PEP 723 dependencies) is the preferred server
language. `packages/core/test/fixtures/temporary-tool-server.mjs` is a minimal reference server.
The task-owned JSON reader at
`$PROMI_ARTIFACTS_DIR/north-like-flexenv-items/tools/json_query.py` is a complete FastMCP example:
its config resource validates `roots`, and each tool resolves requested files beneath those roots.

The request-local FastMCP access pattern is:

```python
meta = context.request_context.meta
config = (meta.model_extra or {}).get("com.promi/temporary-tool-config")
```

## Implementation

- `packages/core/src/temporary-tools-registry.ts`: per-chat registrations, process supervision,
  pinning, the callers file, tokens, and the MCP client.
- `packages/core/src/native-temporary-tools.ts` registers the root chat tool.
- `packages/core/src/native-subagents.ts` resolves temporary-server grants for child tasks.
- `packages/core/src/native-child-temporary-tools.ts` registers the restricted child tool.

The registry tests use a scratch MCP server to check caller scoping and server lifecycle.
