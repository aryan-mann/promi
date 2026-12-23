# Temporary tools

Temporary tools let a regular chat start one local MCP server, use it directly, and share the same running server with its subagents. They are useful when delegated work needs a narrow capability—such as an evaluation runner or bounded structured-data reader—without granting general Bash, Python, filesystem, credential, or network access.

Use live discovery to read the current `temporary_tools` schema before starting, calling, restarting, or stopping a server. Starting a server name for the first time requires user approval. Explicitly replacing or restarting that registered server after its command or pinned files change does not ask again, but changed code is never restarted implicitly. Temporary servers run outside the Bash sandbox with the core process's environment, so Promi refuses to start them while sandbox protection is enabled.

## Giving a subagent a temporary tool

Start the server from the parent chat, approving its first registration, then share it when starting a subagent (`subagents` with `kind: "start"`):

```json
{
  "temporary_tools": [
    {
      "name": "safe-reader",
      "config": {
        "roots": ["/approved/work/sample-a"]
      }
    }
  ]
}
```

`config` is optional, immutable for that grant, and controlled by the parent rather than the subagent. Promi validates it before reporting a successful subagent launch and injects it into MCP request metadata on later calls; it is never merged into model-authored tool arguments. A server that does not support per-subagent configuration accepts only omitted or empty config.

Treat configuration as a restriction on the capability registered when the server started, never as a way to expand it. For example, a reader started with an approved `/approved/work` ceiling may grant one Worker `/approved/work/sample-a`, but must reject `/etc`.

Each subagent receives a separate caller identity and MCP session while sharing the server process. The server remains responsible for enforcing request-scoped configuration, caller budgets, concurrency, cancellation, and side-effect policy. Promi closes the subagent's session when its run ends so the server can stop in-flight work.

For delegation patterns and choosing between trusted files and narrow tools, see [Subagents](promi://subagents.md). Exact server and grant schemas come from live tool discovery, not this guide.
