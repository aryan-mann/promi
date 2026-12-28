# Developing and testing plugins

Use Promi's public native plugin contract and the
[native distribution build guide](native-distribution-build.md) for bundled plugins.
Promi owns discovery, trust, activation, sandboxing and process lifecycle.

## Inspect the actual package

1. Identify the exact plugin root and version from its `plugin.json` and the applicable managed
   copy or discovery root. Settings lists the source. For a bundled plugin, see
   `packages/core/src/core/system/plugins/catalogue.ts`.
2. Read the plugin's manifest, README and native entry. Check the installed versions and public
   APIs of its dependencies against the relevant lockfile.
3. Keep upstream behavior in the package and Promi policy at the host boundary.

## Distribution-owned resource plugins

Built-in plugins live in the `packages/built-in-plugins` workspace package, one folder per plugin
named after its id, with code in `com.promi/tools/` starting at `main.mjs`. They use Promi only
through `@promi/runtime`, never core source. Core-owned behavior they need is a host service or SDK
registrar any plugin can use (`credentialFetch`, `authorizeModel`, `registerToolModelFilters`).
Core's build compiles each into `packages/core/dist/built-in-plugins/<id>/`. Connections and Voice
are core, not plugins. See the package README for the list.

The catalogue points at distribution-owned Agent Plugin roots. Each root holds the manifest and
any skills or canvas assets. Vite compiles the declared native entry into that root in `dist/`.
The slot, CLI and Electron checks require the artifacts listed in
`apps/desktop/scripts/native-distribution-assets.mjs`. Only enabled plugins contribute tools,
skills and surfaces.

`preserveManagedLocal` is host catalogue policy, not a third-party manifest privilege. For such a
successor, a retained **enabled** current copy in the profile's lifecycle record remains the sole
owner. Saved on/off overrides are unchanged. An arbitrary machine folder or discovery symlink cannot
select an override. The supported transition is local **Remove**, then explicit enablement of the
Optional built-in and **Reload**. Remove keeps current/previous/pending copies and never operates on
plugin data. Restore selects retained local code again, subject to its existing data-risk guard.
A bundled successor also advances the retained record's monotonic data-version fence before its
code can load, and refuses data newer than its own contract. No database is read, copied or migrated
by this source-selection logic.

Machine-level name collisions lose to the built-in with a diagnostic.

## Explicit model catalogue refresh

Settings owns `POST /app/models/refresh` (strict optional `provider` request and structured per-provider results in protocol). `ModelSettings.refreshCatalog` calls Pi's public `ModelRuntime.refresh({ providers, force: true, signal })` for connected native providers with a catalogue source. Ordinary resource Reload retains upstream cadence. Explicit refresh respects `PI_OFFLINE`, skips unavailable/plugin-managed/static lists, retains cache on failures, redacts upstream errors and admits one request at a time with a bounded timeout/shutdown signal. It neither reloads plugins nor holds the chat acquisition/lifecycle queue during network work.

Product model-state invalidation updates the composer, provider page and ranked selector. Existing chat model/effort selection imports that provider's persisted catalogue with `allowNetwork: false` under the existing idle/reservation guard before lookup. Refresh itself never switches the active model, enables models/providers, edits ranked pairs or interrupts a turn. Use synthetic catalogue HTTP boundaries in the real core workflow; do not use live tokens or inference to test this path.

## Anthropic authentication

Promi uses the native Anthropic provider for API keys and account sign-in. The pending sign-in form stays in Settings.

Use [Action Cards](action-cards.md) for registered, human-started plugin actions; existing approval and private input owners remain separate.

## Plugin documentation

For setup before activation, use the plugin's optional `com.promi.docs` folder with a required `index.md`. See [the author contract](promi://plugins/building.md). Discovery validates the entry and advertises its virtual address through Settings; `promi://plugin/<name>/...` resolves against the manager's selected candidate, not enabled tools, a caller-supplied folder or the bundled `promi://plugins/` guides. Both the native reader and the file canvas consume checked Markdown bytes, not a filesystem grant. Keep the URI stable and do not import code to read help. For bundled guides include required pages in the distribution asset checks. Verify discovery, reads while off, link containment and normal approval after enabling in isolation.

## Chat-driven setup of existing plugins

Chats turn plugins on or off and change their settings through the `settings` product tool
(`plugin.<id>` with `enable`, `disable` or `configure`; `authorize_plugin` for [plugin key setup](plugin-keys.md)).
Approval is not completion. Queued changes run outside the requesting task, with the result
posted in the asking chat. See `packages/core/src/core/system/product-tools/config-owner.ts`
and [native publication](native-plugins.md) for the per-turn settings boundary.

## Plugins built in chat

The `plugins` product tool is registered under `packages/core/src/core/system/product-tools/`.
It builds native contract-1 plugins. `scaffold` (`packages/core/src/core/system/plugins/scaffold.ts`)
writes a working plugin into a new folder the chat may write (default `<workspace>/plugins/<name>`).
`prepare` copies a folder the
chat may read into the plugin's waiting copy and checks it; nothing loads. `activate`, `rollback`
and `restore` show the exact copy and content digest in the asking chat; that approval is
digest-bound (`chatApprovedPluginCode`) and replaces the Main Chat code-consent prompt for exactly
that content. `remove` asks in the chat too. All four run through `PluginLifecycle` in the
background. Publication waits up to 30 seconds for a naturally idle window without closing chat
admission. If a chat wins the race for that window, publication releases its tentative pause and
tries again before modifying any resources. Only verified replacement and rebind hold the shared
gate; if no window opens, the plugin operation fails and chats keep going. Native tasks, including
tools and hooks, cannot enter the publication queue.
The lifecycle keeps the previous selection while it waits for the drain, so a timed-out upgrade
stays available to retry. `inspect` reads the saved record and marks an apply in progress. Promi posts the outcome
as a chat note and schedules a review in the asking chat. A data-risk downgrade is never accepted from chat;
use Settings → Plugins. The tool is absent
for subagents and refused in automation runs, temporary chats and unattended checks. The bundled
guide [promi://plugins/start.md](promi://plugins/start.md) describes what a plugin can contain.
After a successful apply, existing chats use the updated tools and prompt sections on their next turn.

A preference switch saves immediately. Turning off fences the source immediately. A compatible
installed registration can be reused; first activation, local-copy replacement, shared resource
changes and explicit Reload still use the shared publication barrier. The enable approval is
pinned to the exact source and saved only after verified registration. If publication cannot
finish, follow the plugin’s Reload guidance rather than replaying an approved settings change.

## Add, reload, and test

1. Create or edit the plugin folder.
2. Put it where Promi finds plugins (`~/.well-known/promi/`, alone or in a collection), or prepare
   and activate it with the local lifecycle.
3. Apply it with Settings **Reload** or the lifecycle. Publication drains admitted work, imports the
   approved native code and rebinds conversations. Turning a plugin on (Settings or a confirmed chat
   change) approves its exact code; approvals are saved, so approved plugins load at startup.
4. Smoke-test the resulting tool, command, section or skill in a fresh chat.
5. Report the observed registration and behavior, not merely a successful build.

Enabling native code requires explicit consent of its exact content digest. A loaded plugin's files
cannot change in place: prepare a new immutable copy. There is deliberately no plugin filesystem
watcher.

## Command execution timing

Native contract 1 accepts `execution: "idle"` (the default) or `"immediate"`. Use immediate
only for commands safe alongside an active model turn. `packages/core/src/core/system/plugins/commands.ts` owns native
registration and dispatch. The composer uses the published catalogue and sends submissions through
normal message admission. See the [author-facing contract](promi://plugins/commands.md).

Changing a loaded plugin requires a new approved copy and publication. Verify timing with scripted
model workflows against an isolated core.

## When a restart is required

Restart the development target only when the work changed a Promi host contract or other process-level input, such as:

- core service, runtime, listener, or persistence code;
- Promi or Pi dependencies;
- launch-time environment;
- production renderer or main-process bundles.

An independently loaded plugin implementation, manifest, configuration, prompt, skill, or tool should not require a process restart. If it does, identify the missing public host contract rather than silently treating the plugin as core code. Promi's bundled extensions and prompts are different: editing their repository source requires rebuilding the production application, not merely Reload. Development watchers apply their existing file-specific reload/restart rules. See [Reload, Restart or Rebuild](promi://dev/start.md).

Never restart the stable control conversation as an implicit verification step. Use a sibling development target, or obtain direct approval for that specific interruption.

## Plugin surfaces

Computer providers, plugin pages and their document boundary, live page channels, composer
actions, speech outputs and MCP Apps are covered in [Plugin surfaces](promi://dev/plugin-surfaces.md).
