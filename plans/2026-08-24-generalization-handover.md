# Promi generalization handover

Date: 2026-08-24  
Branch: `main`  
Starting commit: `63cb57d`

## Why this work started

Promi began as a work-specific project. The current goal is a general-purpose desktop AI workspace
whose optional capabilities come from Pi packages. A separate setup can add workplace-specific
packages later; the public repository should not bundle or name those integrations.

## What is complete in this commit

- Removed the bundled work-specific model-provider package and its Vite entry point.
- Removed the connected-work integration from the core, HTTP protocol, app state, interactions,
  renderer, onboarding, tests, and documentation.
- Removed the web-research subagent that depended on that integration. Subagents now consist of:
  - `promi-advisor`: independent reasoning with no tools.
  - `scout`: read-only access to files trusted by the active chat.
- Made model settings provider-neutral. Pi's built-in providers and any future package-provided
  models remain available through the Models settings pane.
- Made onboarding general-purpose. New profiles have no company defaults; only full name and
  preferred name are required.
- Set the native application identifier in both product constants and the Electron packaging
  configuration. (Product constants now use `com.promi`.)
- Updated tests, docs, lockfile, and generated build entries. The repository has no
  case-insensitive references to the removed company or integration names.

A native bundle identifier uses dots because it cannot contain `/`. The PWA manifest ID in
`apps/desktop/src/renderer/public/manifest.webmanifest` is separate; it currently uses `"id": "./"`.

## Plugin architecture implemented after this handover

The interim static catalog described below has now been replaced. Current implementation:

- `packages/core/src/plugin-catalog.json` describes host-native capabilities without external
  package sources.
- XDG config directories, `~/.well-known/promi/plugins.d`, and `~/.promi/plugins.d` supply startup
  catalogs; singular and path-delimited environment overrides support locked-down deployments.
- `packages/core/plugin-catalog.schema.json` is the machine-readable catalog contract.
- `PluginManager` owns catalog policy, user overrides, configuration validation, and presentation.
- `PiPluginMaterializer` installs package sources with Pi, updates Pi's `packages[]`, preserves
  user-owned entries, and writes validated runtime config to `plugin-config.d`.
- Invalid startup catalogs degrade to the host-native catalog with a diagnostic.

See `docs/plugins.md`. The remainder of this section is retained as the historical design context
that led to the implementation.

The previous interim implementation had a static TypeScript catalog and knew about:

- hidden core Personalization;
- hidden core Conversation memory;
- visible, required Subagents;
- automatic, user-disableable Keep me updated.

During removal of the old integrations, the generic `DefaultPackageManager` and `SettingsManager`
code was also removed from this class. That simplification went too far. Do not treat the current
file as the final plugin design, but also do not restore the old large manager wholesale.

The user's clarified direction is:

1. Pi already owns the real extension boundary.
2. Pi packages declare extensions, skills, prompts, and themes through `package.json#pi`.
3. Pi's `DefaultPackageManager` should own install, remove, update, resolution, and package state.
4. Promi should add only a thin product layer for catalog metadata, activation policy, UI, and
   plugin-specific settings.
5. Marketplace support should eventually contribute catalog entries rather than require another
   runtime.

A likely split is:

```text
Promi catalog JSON
  id, name, description, source, activation, visibility, configuration schema
                         |
                         v
Settings UI -> user choices and configuration
                         |
                         v
Pi agent/settings.json -> packages[] and resource filters
                         |
                         v
Pi DefaultPackageManager -> installs and resolves Pi resources
```

The package itself should remain authoritative for technical resources:

```json
{
  "name": "pi-example",
  "keywords": ["pi-package"],
  "pi": {
    "extensions": ["./extensions"],
    "skills": ["./skills"]
  }
}
```

Promi's catalog should contain only the product-facing fields Pi does not provide. The exact file
location and schema have not been implemented yet. A reasonable starting point is a checked-in
`plugins/catalog.json` validated at startup, with marketplace entries using the same schema later.

Pi packages execute arbitrary code with full core-process access. Installation consent and package
trust will matter when marketplace work begins; Pi's package boundary is extensibility, not a
sandbox.

## Original recommended next steps (now completed by the catalog/materializer work)

1. Replace the interim static `PluginManager` with a thin catalog/service layer around Pi's
   `DefaultPackageManager` and `SettingsManager`.
2. Define and validate the Promi catalog JSON. Keep package resource declarations in
   `package.json#pi` rather than duplicating them.
3. Decide how bundled core capabilities appear in the catalog:
   - host-native capabilities can remain core-owned but use the same metadata/UI contract;
   - ordinary extensions should become local or pinned Pi packages where practical.
4. Have the Settings UI mutate user state and let the service materialize Pi's `packages[]` and
   resource filters.
5. Add installation/removal progress to app state only as a presentation of Pi package-manager
   events.
6. Re-run the verification commands below and inspect the Plugins and Models panes manually.

Items 1–5 are implemented. Automated verification has been rerun; UI inspection remains a manual
follow-up because repository instructions prohibit launching the app without an explicit one-time
invitation.

## Verification at handover

These passed after the integration removal:

```bash
pnpm test
pnpm typecheck
pnpm --filter @promi/desktop build
env PROMI_PROFILE_HOME=/tmp/promi-generic-probe-20260824 node apps/desktop/probe-core.mjs
```

Results:

- 57 test files passed.
- 230 tests passed.
- All six workspace packages with a typecheck script passed strict TypeScript checking.
- Desktop production bundles built successfully.
- The headless core probe started with only Subagents and Keep me updated exposed in Settings.
- The core build emitted onboarding, Electron, subagent-tools, and observational-memory extensions;
  it did not emit the removed provider extension.

The app itself was not launched, in accordance with `AGENTS.md`.

## Local profile state is not in Git

The local profile under `~/.promi` was also cleaned manually:

- stale provider/model override lines were removed from `config.json`;
- the generated Advisor and Scout definitions no longer load the removed provider extension;
- the obsolete generated Researcher definition was removed.

Historical chats and transcripts were deliberately left untouched. They may still record old model
references or past conversation text, which is user history rather than bundled product behavior.

When moving computers, pushing this repository does **not** transfer `~/.promi`, credentials, chat
transcripts, trusted-directory grants, or `~/.agents`. Copy those separately if they should move to
the new machine, and protect `auth.json` and any other credentials while doing so.
