# Plugin code basics

A plugin's code is one JavaScript module, `com.promi/entry.mjs`, named by `com.promi.native.entry`
in `plugin.json` ([layout](promi://plugins/building.md#layout)). Its default export receives the host
and returns one extension named `plugin.<manifest name>`.

```js
import { defineExtension, defineTool, section } from "<the SDK path the scaffold wrote>";
import { schema } from "<the schema path the scaffold wrote>";

export default host => defineExtension({
  name: "plugin.reading-list",
  tools: [defineTool({ /* … */ })],
  sections: [ /* optional prompt sections */ ],
});
```

- Keep the two import lines the scaffold wrote: they point at the exact SDK Promi runs, so the
  plugin needs no `node_modules`. The examples in these guides write `@promi/runtime/plugins` and
  `@promi/runtime/native` for short. Node's built-in modules are available too.
- An extension may contain [tools](promi://plugins/tools.md) and prompt sections. Event hooks,
  wrappers and task definitions are refused.
- `host.settings()` returns the plugin's current [settings](promi://plugins/settings.md). A settings
  change can bind the same factory again without reimporting the module. Keep settings and
  state in the factory, not module globals. A revoked binding cannot start new calls.
- `host.onDispose(cleanup)` runs when this copy of the code is unloaded. Start timers, watchers,
  sockets or processes from a tool or command that needs them, never at import, and stop them here.
- `host.info.sectionPrefix` is the prefix every prompt section key must start with.
- Register [slash commands](promi://plugins/commands.md) with `registerNativePluginCommands(host, …)`.
- Add model providers with `registerNativePluginProviders(host).register(id, config)`; see
  [Model providers](#model-providers).
- Add skills and MCP servers while running; see [Skills and MCP servers from
  code](#skills-and-mcp-servers-from-code).
- Ask the person in the calling chat with `promi.confirm`; see [Asking the user](#asking-the-user).
- The code reads and writes files with Node directly, so it is not limited to trusted folders. Touch
  only what the user asked for. `host.call(api, "plugin.metadata", null, context)` includes
  `artifactsDir` for interactive chat tools (null for pages and unattended calls). Use this
  host-provided root for generated files, not a guessed home path. It is not permission to share files.

## Prompt sections

A section adds stable text to the system prompt of every chat while the plugin is on. Use one only
for guidance that applies to every turn; put task instructions in a [skill](promi://plugins/skills.md).

```js
section({ key: `${host.info.sectionPrefix}guide`, render: () => "Use reading_list_add to keep the reading list." })
```

The text must not change from turn to turn: no times, counters or live state.

## Model providers

A plugin can add model providers to Settings → Models. List each provider id in
`com.promi.native.providers` in `plugin.json`, then register it with a Pi coding-agent style
config: `baseUrl`, `api`, `apiKey`, `models`, and optionally `streamSimple` (its own request
code for models using the provider's `api`), `classifiers` and `refreshModels` (called on add and
on Refresh). `apiKey` is an environment variable name, `$NAME`, a literal key or
`no-auth-required`; `!command` keys and OAuth sign-in are not supported. A plugin cannot replace a
built-in, `models.json` or another plugin's provider. Its providers disappear when it turns off.
A plugin that adds model providers (declared providers or a Pi provider package) and is on by
default, or that the user turned on, loads without approval. Turning it off still sticks.

`createPiProviderCompat(host)` gives existing Pi provider code the `pi.registerProvider`,
`pi.unregisterProvider` and `pi.registerCommand` calls it expects. A plugin whose
`com.promi.package` is a Pi provider package (a local `./com.promi/...` folder, or a `git:`
package already checked out at `<profile>/agent/git/<host>/<path>` at the pinned commit) runs that
package unmodified this way. Other Pi extension APIs, such as `pi.registerTool`, fail when called,
and Promi never clones or installs packages.

## Skills and MCP servers from code

A plugin's `skills/` folder and `mcp.json` are read when it turns on. To add them while it runs
instead, call each once in the factory and use the result any time until the plugin unloads:

```js
const skills = registerNativePluginSkills(host);
skills.register("reading-list", { path: join(host.source.root, "com.promi", "reading-list") });
skills.register("reading-tips", { markdown: "---\nname: reading-tips\n…---\n\nBody", files: { "notes.md": "…" } });
const servers = registerNativePluginMcpServers(host);
servers.register("search", { type: "streamable-http", url: "https://search.example/mcp" });
```

- A skill is a folder with `SKILL.md` (and the files it refers to), a single Markdown file, or
  inline text. Promi copies it into the profile when registered and deletes the copy on
  `unregister`, when the plugin turns off or when it reloads. Edits to the original need another
  `register`. Open chats see a new skill after the next Reload.
- An MCP server uses the `mcp.json` server format and is named `<plugin>__<name>`, like one from
  `mcp.json`. A plugin cannot set `disabled`, `enabled` or `hostCredential`.
- At most 64 skills and 32 servers per plugin.

## Asking the user

`host.call(api, "promi.confirm", { title, message?, confirmLabel?, details?, timeoutSeconds? }, context)`
shows a yes/no prompt in the chat that called the tool, titled with the plugin's name, and returns
`{ confirmed, interactive }`. In an automation or another run nobody is watching, nothing is shown
and it returns `{ confirmed: false, interactive: false }`. An unanswered prompt closes after
`timeoutSeconds` and counts as no. `host.call(api, "promi.interactive", null, context)` returns
`{ interactive }` without asking, so a tool can refuse before starting work it would need to
confirm.

## What a plugin cannot do

- Hook into chats: add context when a chat starts, block tool calls, act when a turn ends.
- Add composer suggestions, composer buttons or voices. Composer actions and speech outputs are
  for built-in plugins only.
- Turn on its own MCP servers: each starts off in Settings → Connections until the user turns it
  on, and again after its definition changes.
- Open windows of its own or add host-native interface surfaces. A plugin can draw its own interface inside an approved [canvas page](pages.md).
