# Building a plugin

A plugin is an [Agent Plugin](https://agent-plugins.org/) folder. It needs no install or build step:
Promi imports its JavaScript directly, and the scaffold points it at the plugin SDK Promi itself
runs. Do not add dependencies.

## Workflow

Use the `plugins` tool. It is not offered to automation runs or temporary chats.

1. **Scaffold**: `scaffold { name, directory?, displayName?, description? }`. `name` is lower-case
   words joined by hyphens, such as `reading-list`. The folder defaults to `plugins/<name>` in the
   workspace; a `directory` must be new or empty and in a folder this chat may write. It writes a
   working plugin with one tool and one setting, and never overwrites a file.
2. **Edit** the files to do what the user asked. Keep the request small and concrete; ask if it is
   unclear what the plugin should do.
3. **Prepare**: `prepare { source }` copies the folder into the plugin's waiting copy and checks it.
   Nothing running changes. Fix every reported problem and prepare again; a new prepare replaces
   the waiting copy.
4. **Activate**: `activate { plugin }`. The user sees the exact code (its digest) and approves it in
   this chat. Approval leaves the change pending. Promi remembers it, so the plugin loads again at
   the next start; changed code needs a new activate.
5. **Try it** on a later turn, after Promi's note confirms success. Call the new tool or command and
   report what happened.
6. **Change it**: edit the folder, prepare again, activate again. Never edit an installed copy: a
   loaded plugin's files cannot change in place, so running code changes only through prepare and
   activate.
7. **Undo**: `rollback { plugin }` swaps back to the one previous copy (rolling back again goes
   forward). `remove { plugin }` turns the plugin off and keeps it; `restore { plugin }` turns it
   back on. `inspect` shows the saved current, previous and waiting copies, and flags a change
   still being applied.

Browser-only plugins (stylesheets and standalone Canvas pages) can install, switch versions, turn
on or off, and be removed or restored during a reply. A panel with tool or native channel access
is not treated as browser-only. Replacing native code or shared resources still waits for an idle window
without interrupting them. When a chat requests a plugin change,
Promi posts a progress note and wakes that chat to review the outcome at its next safe boundary.
The note is attributed to Promi, not the user, and does not approve another action. If the selected copy can't load, Promi keeps it waiting and restores the previous selection.
An older copy stays off if it can't safely read the plugin's current data. After an interrupted change,
Promi reports what it knows in the original chat without rerunning the operation. Check the current
selection before asking to retry.

In Settings → Plugins, a prepared plugin that has never been installed appears **Off**. Turning it on
activates the prepared copy. **Manage** still provides version and removal actions for existing
installs, including activating a prepared update. A data-risk warning (see [Plugin data](#plugin-data))
must be accepted there.

Promi keeps at most three copies per plugin, under `<profile>/plugins/<name>/`; older ones are
deleted once a newer one is live. Source history belongs in the source folder (Git), not in Promi.
An installed copy must be self-contained: symbolic links are refused, `.git` is not copied, and every
path in the manifest must stay inside the folder.

## Help before activation

Declare `"docs": "./docs"` inside `extensions["com.promi"]` to offer an optional guide in Settings discovery. Use a folder inside the plugin. Its nonempty `index.md` is required. A plugin named `reading-list` publishes `promi://plugin/reading-list/index.md`; link further pages using full addresses like `promi://plugin/reading-list/setup.md`. The name is the manifest name, not the display name. Use lowercase filenames, no queries or fragments. Only unlinked UTF-8 Markdown files are served, at most 48 KiB and 2,000 lines per page.

These pages can be read when the plugin is **off**. Keep them public: no secrets, personal paths or private state. Start with prerequisites, what the user approves, how to verify success and what to do if setup stalls. Use [private key setup](promi://plugins/settings.md) for credentials. A guide is not a skill or permission to act.

## Layout

```text
reading-list/
  plugin.json                   Manifest: name, version, description, Promi settings
  docs/index.md                Required entry page if you declare docs
  skills/reading-list/SKILL.md  Optional: instructions for the model
  com.promi/                    Files only Promi reads
    entry.mjs                   The code: tools, prompt sections, commands, event sources
    ui/<page>.html              Optional: canvas pages (see promi://plugins/pages.md)
    ui/<component>.xml          Optional: native message UI
    theme.css                   Optional: an app-wide stylesheet (promi://plugins/styles.md)
```

## Manifest

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  "name": "reading-list",
  "version": "0.1.0",
  "description": "Keeps a reading list in the chat's folder.",
  "extensions": {
    "com.promi": {
      "displayName": "Reading list",
      "category": "Reading",
      "defaultEnabled": true,
      "native": { "contract": 1, "entry": "./com.promi/entry.mjs" },
      "tools": { "direct": ["reading_list_add"] }
    }
  }
}
```

- `plugin.json` follows Agent Plugins 1.0 exactly: no other top-level fields. Everything for Promi
  goes in `extensions["com.promi"]`.
- `name` is the plugin's stable identity: lower-case letters, digits and single hyphens. Users,
  settings and tool policies refer to it and to tool names. Renaming either breaks existing users.
- `displayName` and `category` are what Settings → Plugins shows. `defaultEnabled: true` turns the
  plugin on until the user turns it off; plugins are off by default.
- `native` names the code: contract `1` and an entry file under `./com.promi/`.
- `tools.direct` puts a tool's full definition in every chat's prompt; `tools.pinned` lists only its
  name. Other tools are found through tool search.
- `apiVersion` (optional) is the plugin host API the plugin needs. A plugin that needs a newer API
  than this Promi provides is refused at prepare.
- `dataVersion` (optional): see [Plugin data](#plugin-data).
- `mcp.json` (optional) lists MCP servers in the standard `mcpServers` format. Each appears in
  Settings → Connections as `<plugin>__<server>`, marked as the plugin's and off until the user
  turns it on. `com.promi.mcp.<server>` can set `oauthClientId` and `lifecycle`. A server the
  user configured with the same name wins.
- Each field is checked on its own, so a mistake disables only that part, but prepare refuses the
  plugin until every reported problem is fixed.

## Adding each kind

The code itself is described in [plugin code basics](promi://plugins/code.md). Each kind has its own
page: [skills](promi://plugins/skills.md), [tools](promi://plugins/tools.md),
[slash commands](promi://plugins/commands.md), [event sources for chat subscriptions](promi://plugins/event-sources.md),
[settings](promi://plugins/settings.md),
[credentials](promi://plugins/credentials.md), [file viewers](promi://plugins/file-viewers.md),
[chat panels](promi://plugins/panels.md), [sidebar pages](promi://plugins/sidebar-pages.md) and
[app-wide styles](promi://plugins/styles.md). Page kinds share [how pages work](promi://plugins/pages.md).

## Plugin data

A plugin owns its data, for example a `reading-list.json` in the chat's folder. Promi never copies,
migrates or rolls it back: rollback changes code only. Keep formats readable by older versions. If
a change means older code could misread the data, raise `com.promi.dataVersion` (an integer) in
`plugin.json`; Promi then warns the user before older code runs over that data.

## Checks before activating

- Prepare reports no problems.
- Every tool has a clear description, bounded parameters, and `executionMode: "sequential"` when it
  changes files or state.
- The skill names the tools and says when to use them.
- Tell the user in plain words what the plugin will be able to read, change or reach, since its code
  runs with the user's account access.
