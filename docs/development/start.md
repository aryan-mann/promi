# Developing Promi from Promi

For bootstrap, storage ownership, resource publication, or shutdown work, see [Application runtime](promi://dev/application-runtime.md).

Read this page before investigating or changing Promi itself or the Pi coding-agent foundation beneath it. The launcher-owned runtime manifest is authoritative for the current instance; repository documentation is authoritative for source and verification rules.

## Identify the current instance first

Before consequential work:

1. Print only `$PROMI_RUNTIME_MANIFEST`, not the rest of the environment.
2. Read that absolute JSON path.
3. Treat its `identity`, `state`, `origin`, `launchCommand`, and `processManager` fields as authoritative.
4. Check that a manifest recorded as `running` still names a live PID before relying on it.
5. Read other manifests beside it only when another instance or target is relevant. A manifest is latest-known state, not proof that its process is alive.

If the variable is absent or its file is invalid, say that the process lacks Promi runtime metadata. Do not invent its mode, origin, repository root, or process-manager location. Never stop a recorded PID without the user's explicit request.

See [Runtime registry](promi://dev/runtime-registry.md) for the manifest contract.
For local production browser sharing without a core restart, see [Tailscale Serve](promi://dev/tailscale-serve.md). Host adoption remains separately authorized.

## Check that the instance can be changed

A manifest whose `identity.repositoryRoot` has no `.git` directory, such as an installed release under `~/.local/share/promi/` started with `promi start` or `promi start:bg`, is a compiled bundle with no source. On that instance:

- Plugins, skills, configuration, and MCP connections work normally and apply with **Reload**.
- Changes to Promi itself (renderer, core, bundled extensions, these docs) cannot be made. Do not hand-patch compiled bundles: an update overwrites them and nothing verifies them.

Before attempting such a change, tell the user plainly, for example: "This is the installed release, so I can only add plugins here. To change Promi itself, run it from a source checkout with `pnpm start:tailscale`." Then stop until they switch or ask for a plugin instead.

### Installed desktop profile

Finder launches keep chats, plugins and the optional desktop password in a separate profile under ~/Library/Application Support/Promi/profile. Updates replace the application bundle and keep this directory. The browser and older ~/.promi data are separate. No credentials or conversations are imported automatically. An explicit PROMI_PROFILE_HOME or PROMI_PROFILE_DIRNAME takes priority. Only one launcher may own a profile at a time.

### Running in the background on macOS

Enable **Promi → Run in Background** to keep the core running without a Dock icon when the last window closes. The window closes normally, freeing its renderer. Use the Promi menu bar icon to reopen the window. **Quit Promi Completely** in either the app menu or the menu bar icon stops the core and releases the profile. Use it before manually replacing the app. You can also quit with ⌘Q while the app is active. **Open at Login** is independent. Enable both for a quiet start at login.

### Porting custom changes from a Mac installation

To open the same workspace from another device, use **Promi → Sign-in & Remote Access…**. Choose **Create passkey**, confirm sharing, save the passkey in your browser and approve it on this Mac. See [Tailscale Serve sharing](tailscale-serve.md) for prerequisites and cleanup.

The packaged Mac app has no editable source tree and may have no runtime manifest. Do not edit the signed bundle. User plugins and their lifecycle records belong to the profile and survive app replacement. Check for a plugin compatibility or name conflict before assuming data was lost.

A user may explicitly request a port into a **separate** source checkout. Establish the old base and target release tag, obtain the edited checkout or patch and permission to inspect it, and inventory tracked and untracked changes without exposing credentials or profile files. Compare against the target and identify changes already present upstream. Propose a plugin where possible. With approval, port to an independent copy, test it and report remaining conflicts. Keep the original untouched. A custom app build requires a separate launch decision and cannot be installed as an official update.

## Use a stable control plane

Prefer two web instances from the same checkout:

- `pnpm start:tailscale` is the stable production control conversation.
- `pnpm dev:tailscale` is the watched development target with core rebuilds and renderer HMR.

Make changes from production so development can reload or restart without terminating the conversation doing the work. The production and development profiles are intentionally isolated even though their launchers share the runtime registry and machine-level plugin discovery.

If the current manifest says this conversation is running in development mode, warn and refuse a change or restart that would reload or terminate that same instance. Proceed only when the user directly overrides that specific action. Never send Ctrl+C or an equivalent stop signal to the pane hosting the current conversation; operate on a sibling target or leave instructions for the user.

Persistent processes must follow the `background-processes` skill. Runtime manifests, not pane labels, identify Promi instances.

## Choose Reload, Restart or Rebuild

Use the action that matches the change. See [Application supervisor](promi://dev/supervisor.md)
for production browser lifecycle, isolated dependency installation, two-slot retention and manual supervisor adoption.

When the production core or application build is unavailable, open `/__supervisor` at its browser origin for independent recovery and diagnostics. Do not replace a recovery fence or disabled action with an unapproved process kill or profile repair.

| Change | Action |
| --- | --- |
| Installed plugin resources, plugin folders, skills, prompts, configuration, or credentials | **Reload** |
| Production core, bundled plugin/prompt, or renderer source | **Rebuild** through the production browser supervisor |
| Recover a stopped application or restart its process without source changes | **Restart** using the current compiled build |
| Application dependency manifests, lockfile or maintained patches | **Rebuild** installs the captured lockfile inside standby |
| Supervisor implementation or bootstrap dependencies, Node/pnpm, or launch-time environment | Separately authorized manual stop and launch |
| Renderer code in repository development | Let HMR apply it |
| Renderer code in production | Rebuild, then use the browser's explicit update flow |

**Reload** means full in-process reconciliation: re-read configuration and credentials, rediscover plugins, publish approved sources, refresh shared resources, and rebind affected chats after admitted work settles. A reload requested from chat applies after its own turn finishes.

Reload reads installed resources; it does not compile edits to bundled Promi plugins or prompts. In repository development, the existing watchers rebuild and apply those changes; follow the file-specific reload/restart rules in `AGENTS.md`.

**Restart** restarts the application process from the existing build without resetting chats, settings, or other profile data; **Rebuild** installs the captured lockfile in standby and compiles the local checkout without fetching Git changes. Required packages may be downloaded; the checkout installation stays untouched. Both require explicit human confirmation and drain existing work before replacement. Neither is a stronger synonym for Reload. Unsupported launch modes must say so, not simulate success. Never stop the current control process as a substitute for an unavailable lifecycle action.

See [Plugin development](promi://dev/plugins.md) for the add–reload–test workflow and [Plugin surfaces](promi://dev/plugin-surfaces.md) for pages, live channels, composer actions, speech outputs and MCP Apps. For model-requested access to files outside chat trust, see [one-time filesystem approvals](promi://dev/filesystem-approvals.md).

Chat transcripts, product metadata and indexes are kept apart; see [Transcripts and storage](promi://dev/transcripts.md) before changing how chats are stored, copied or recovered.

Durable structured state deliberately shared with assistants belongs only in the narrow profile `state/` subtree. See [Model-visible durable state](promi://dev/model-visible-state.md) before changing that trust boundary or its review database.

## Read repository instructions

Resolve repository paths from `identity.repositoryRoot` in the runtime manifest.

1. Read `AGENTS.md` completely before changing Promi.
2. Follow the focused documents under `docs/`; this `docs/development/` tree is also exposed read-only as `promi://dev/`.
3. For renderer work, read the repository's React/TypeScript skill and every referenced rule relevant to the change.
4. Respect the repository's no-launch rule. Tests, typecheck, and allowed builds do not grant permission to start Promi.

Use [Verification](promi://dev/verification.md) before finishing changes.
For chat-opening, slow-plugin and responsiveness investigations, use
[bounded local performance diagnostics](promi://dev/performance.md).
For installable-browser names, generated icons and per-origin host settings, see [PWA identity](promi://dev/pwa-identity.md).
For encrypted credentials, private entry and source/destination-bound consumers, see [Credentials Vault](promi://dev/credential-vault.md).

## Pi documentation

Use the pinned package manifests and public API documentation in
`packages/runtime/node_modules/@earendil-works/`, starting with `pi-durable/README.md`.
For Promi's plugin API, see `packages/runtime/src/plugins.ts` and
[the native plugin guide](promi://plugins/building.md).

Read the relevant API documentation and follow its local references before implementing native plugins, providers, models or SDK integrations.
