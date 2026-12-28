# Built-in plugins

The plugins that ship with Promi, one folder per plugin. The folder name is the plugin's id
(`name` in its `plugin.json`).

| Folder | Plugin |
| --- | --- |
| `todo-board` | Todo board: the ranked todo list, its page and the `kanban-todo` skill. |
| `time-awareness` | Time awareness: the local-time and elapsed-time context in chats. |
| `computer-use` | Optional supervised window and isolated browser control using Cua Driver. |
| [Discord](discord/README.md) | Optional Discord conversation subscriptions, catch-up, native replies and progress updates. |
| `pi-web-search` | Web search and `read_url`. |

Each plugin keeps its code in `com.promi/tools/`, starting at `main.mjs`. Core's build compiles that
entry into one self-contained file at `packages/core/dist/built-in-plugins/<id>/` and copies the
rest of the folder (manifest, README, `com.promi/ui/`, `skills/`) beside it. `tools/` and `tests/`
are not shipped as files.

A plugin here uses Promi only through `@promi/runtime` (the plugin SDK), like any other plugin.
For example, Web search sends Jina requests with the saved key through `credentialRequest`, checks
its search model with `authorizeModel`, and limits `url_context` to Gemini and Ollama Cloud with
`registerToolModelFilters`.

Voice and Connections are part of core, not this package.
