# Developing Promi from Promi

Read this before investigating Promi or its Pi foundation. Use the running instance for
identity, the target checkout for source rules and [Verification](promi://dev/verification.md)
for checks. Editing source is not permission to launch, install or activate anything.

## Identify the instance and target

1. Print only `$PROMI_RUNTIME_MANIFEST`, not the environment. Read the JSON at that absolute
   path. Use `identity`, `state`, `origin`, `launchCommand` and optional `processManager`.
   If missing or invalid, report missing runtime metadata; don't infer an instance or target.
2. Confirm a running launcher's `process.pid` is live. A supervisor can be running with
   the application down: check the lifecycle phase and application PID separately. Consult
   sibling manifests only for relevant targets. See [Runtime registry](promi://dev/runtime-registry.md).
3. Locate source from `identity.repositoryRoot`; verify it's the intended checkout. Read its
   **entire `AGENTS.md`** before edits. Never patch an installed bundle. If only compiled
   files are available, explain that source changes require a checkout and stop until the
   user switches or chooses a plugin instead.

Prefer a stable production conversation (`pnpm start:tailscale`) and separate watched target
(`pnpm dev:tailscale`) from the same checkout, with isolated profiles. These are **user**
launch commands. If an edit or restart would reload or terminate this development conversation,
warn and refuse unless the user directly overrides that specific action. Never send Ctrl+C
or another stop signal to this chat's host. Stopping another instance requires an explicit
request and verified identity. Use the `background-processes` skill for persistent work.

### Installed desktop profile

Finder launches keep chats, plugins and the optional desktop password in a separate profile under ~/Library/Application Support/Promi/profile. Updates replace the application bundle and keep this directory. The browser and older ~/.promi data are separate. No credentials or conversations are imported automatically. An explicit PROMI_PROFILE_HOME or PROMI_PROFILE_DIRNAME takes priority. Only one launcher may own a profile at a time.

### Running in the background on macOS

Enable **Promi → Run in Background** to keep the core running without a Dock icon when the last window closes. The window closes normally, freeing its renderer. Use the Promi menu bar icon to reopen the window. **Quit Promi Completely** in either the app menu or the menu bar icon stops the core and releases the profile. Use it before manually replacing the app. You can also quit with ⌘Q while the app is active. **Open at Login** is independent. Enable both for a quiet start at login.

### Porting custom changes from a Mac installation

To open the same workspace from another device, use **Promi → Sign-in & Remote Access…**. Choose **Create passkey**, confirm sharing, save the passkey in your browser and approve it on this Mac. See [Tailscale Serve sharing](tailscale-serve.md) for prerequisites and cleanup.

The packaged Mac app has no editable source tree and may have no runtime manifest. Do not edit the signed bundle. User plugins and their lifecycle records belong to the profile and survive app replacement. Check for a plugin compatibility or name conflict before assuming data was lost.

A user may explicitly request a port into a **separate** source checkout. Establish the old base and target release tag, obtain the edited checkout or patch and permission to inspect it, and inventory tracked and untracked changes without exposing credentials or profile files. Compare against the target and identify changes already present upstream. Propose a plugin where possible. With approval, port to an independent copy, test it and report remaining conflicts. Keep the original untouched. A custom app build requires a separate launch decision and cannot be installed as an official update.

## Choose Reload, Restart or Rebuild

| What changed? | What applies it? |
| --- | --- |
| Installed plugins, skills, prompts, configuration or credentials | **Reload** reconciles resources and rebinds chats after admitted work, including the requesting turn, settles. It doesn't compile source. |
| Watched development source | Renderer HMR or the core build watcher. Core changes can restart the process. |
| Production application source, bundled prompts/plugins, these guides, lockfile or patches | **Rebuild** captures the local checkout, installs locked dependencies in standby and compiles. It can download packages, not Git changes. Use the browser update flow for renderer changes. |
| Process recovery without source changes | **Restart** reuses the compiled build. |
| Supervisor, bootstrap dependencies, toolchain or launch environment | Separately authorized manual stop and launch. |

Restart and Rebuild require explicit human confirmation and drain work before replacement.
These [supervisor controls](promi://dev/supervisor.md) are for repository production web hosts.
Report unsupported modes honestly. For recovery use `/__supervisor` at the browser origin;
never bypass a disabled action, lock or recovery fence.

## Follow the relevant guide

- **Contribute a local change upstream:** [Prepare a pull request](promi://dev/contributing.md) without publishing unrelated edits.
- **Screenshots and simulated UI states:** [Visual testing](promi://dev/visual-testing.md) — disposable profile, scripted data and a Discord watch example.
- **Host:** [Runtime](promi://dev/application-runtime.md), [security boundaries](promi://dev/host-boundaries.md),
  [Tailscale Serve](promi://dev/tailscale-serve.md), [PWA identity](promi://dev/pwa-identity.md).
- **Data:** [Transcripts](promi://dev/transcripts.md), [model-visible state](promi://dev/model-visible-state.md),
  [file approvals](promi://dev/filesystem-approvals.md), [Vault](promi://dev/credential-vault.md).
- **Interface:** [Renderer](promi://dev/renderer.md) plus the repository React/TypeScript skill
  and relevant rules, [performance](promi://dev/performance.md), [prompts and docs](promi://dev/prompts-and-docs.md).
- **Plugins and providers:** [Development](promi://dev/plugins.md), [native composition](promi://dev/native-plugins.md),
  [surfaces](promi://dev/plugin-surfaces.md), [author API](promi://plugins/building.md).
  Before SDK, plugin, provider or model work, read the pinned manifests and applicable API
  references under `packages/runtime/node_modules/@earendil-works/`, starting with
  `pi-durable/README.md`. Follow local references; Promi's API is in `packages/runtime/src/plugins.ts`.
