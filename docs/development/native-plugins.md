# Native plugin composition

Normal native production uses `openNativeApplication`. The explicitly restricted
`openPluginlessNativeApplication` is a fixture selection of the same foundation, not a
production fallback. The composition version is distinct from each plugin's native contract.
Do not turn every historical package on or resolve legacy package aliases to simulate a port.

## Ownership

`packages/core/src/core/system/plugins/composition.ts` composes the actual `NativePluginManager` with the runtime's
registry/secure wrapper and the product's single admission gate. `packages/core/src/core/system/plugins/callers.ts`
retains genuine kernel root proofs and issues page calls as ordinary native owned tool tasks.
`packages/core/src/core/system/plugins/services.ts` provides source-owned metadata, including the existing Todo metadata
service. Interactive non-page callers can locate the shared artifacts directory through
`plugin.metadata.artifactsDir`. This is a location, not a trust or disclosure grant. There is no second Harness, AgentSession or shadow queue.

A plugin's `com.promi.native` entry returns an actual native extension through
`@promi/runtime/plugins`. Source/content consent grants trusted local Node code execution,
not a sandbox. Page approval, filesystem trust, tool policies and credential consent remain
independent. No secret or legacy approval is automatically migrated. Contract 1 supplies tools
and namespaced stable sections, along with native slash command registration.

The distribution catalogue contains explicit adopted native roots. The native Todo manifest is
optional and disabled by default. Discovery,
code import, enablement and opening its page must not allocate its SQLite database. Its actual
tools own database access after authenticated host metadata resolution.

## Command and reference ownership

`packages/core/src/core/chats/host-commands.ts` owns reserved host names and argument choices;
`chats/service/messages.ts` handles admission, with `/reload` deliberately outside the ordinary
lease. A reserved plugin command is not published and cannot shadow the host.
For searchable `@` entries and inert-until-clicked Markdown links, see
[panel references](promi://plugins/panels.md). These are declarative panel metadata, not
URL dispatch, plugin invocation on render or a new grant.

## Model providers and Pi provider packages

`registerNativePluginProviders(host)` (runtime `packages/runtime/src/plugin-providers.ts`) records a source's provider
configs; `bindNativePluginProviders` (`packages/core/src/core/system/plugins/providers.ts`) composes them into
`NativeModelSettings` with the owning plugin id, refuses ids that are undeclared or already owned
by a built-in, `models.json` or another plugin, refreshes newly added providers and removes them
when the source retires. Custom `streamSimple` serves only models whose `api` matches the
provider's; other models use the native OpenAI, Anthropic and Mistral adapters or are dropped
with a diagnostic.

`createPiProviderCompat(host)` maps Pi's `registerProvider`, `unregisterProvider` and
`registerCommand`; every other `ExtensionAPI` member throws. A legacy `com.promi.package` that is a
local or already-checked-out `git:` Pi package loads through `loadPiProviderPackage`, which maps
the package's own imports of `@earendil-works/pi-ai` to the runtime's copy and
`@earendil-works/pi-coding-agent` to `@promi/runtime/pi-coding-agent` with a process-wide Node
resolve hook. Its approved content digest covers the plugin root and the package folder,
excluding `node_modules`; dependencies are trusted as installed. Promi never clones or installs.

Built-in plugins, and provider plugins whose activation isn't `disabled` or whose preference is
`enabled`, skip the code consent callback (`NativePluginManager` activation). Other native plugins
need consent, which never prompts (`packages/core/src/core/system/plugins/code-consent.ts`): it approves the
plugin the person turned on in Settings or confirmed from a chat, or code saved in
`plugin-code-approvals.json` for the same plugin, folder and digest. Otherwise the plugin shows as
off. Bootstrap runs one plugin publication after the listener starts so saved approvals load
without Reload.

## Publication and Reload

Settings can save preferences before application. Browser-only changes can take effect immediately.
For ordinary settings, the manager reuses the verified factory and the same secured registration
under ordinary lifecycle admission, never changing the Pi registry. Fresh bindings have distinct
source revisions, invocation scopes and approval contexts. An unchanged [plugin key approval](plugin-keys.md) can outlive a publication. Compare tool metadata, section
keys and model filters before switching; no new code, changed skill paths, providers, MCP
servers or host-only tools here. A simple off switch may leave an inert registration excluded
from root selection until Reload. Re-enabling still needs exact consent.

Root prompt preparation pins source revisions by native conversation and run, not by open tab
or HTTP submit. A queued follow-up or wake picks up the latest binding independently. During
the old turn, keep previously rendered section text, not old authority: deny calls that would
cross the settings boundary. Revocation can reject in-flight results. Check with two held model
replies, change settings, then run an idle chat and release one queued follow-up before the
other reply ends. Check the unchanged permission guard and rejection of the old source proof.

Changes to the native registry or shared resources wait for a quiet window. Overlapping
Reload requests share that wait until discovery starts. Ordinary Reload retains sources with verified
unchanged identity, content, configuration and setup. Recovery reloads sources afresh. The gate pauses
new admissions for publication, verifies drain, refreshes skills and templates and rebinds changed
root selections before release. A chat observation can await a short pause without holding admission.
Commands and writes are never replayed. Background/blocked/sleeping work is not assumed idle just because a
foreground conversation stopped streaming. Finish or explicitly stop it rather than remove its
code underneath it. The sole future-work exception is the actual compiled scheduler’s
receipt-bound parked metadata under its nominal retry fence, not a sleeping-name allowlist.
The runtime-bound quiescence proof stays the same through manager publication, resource/root rebind, recovery preflight and judge refresh. Without that
proof the old strict empty-graph path remains. A failed partial publication/rebind retains
both its issued pause lease and schedule pin until explicit successful recovery.

Model-initiated Reload cannot await its own task drain. Use the service's safe-boundary handoff;
Settings HTTP reload runs outside an admitted work lease. Keep explicit discovery/Reload: no
plugin filesystem watcher. Changed-in-place imported Node source is still rejected; prepare a new
immutable copy. Managed owner selection and monotonic data-risk fences remain authoritative.

Registry mutations regenerate the native permission guard. Refresh the **same** concrete private
permission/schedule owners only at the drained boundary, against the actual new guard; do not
remove source checks, replace an owner or reinterpret a saved approval as a new grant. Every
explicit extension selection must retain the mandatory permission/source/host guards.

Persistent event subscriptions use `builtin:<plugin id>` plus the inventory digest and configuration for host-identified bundled plugins only. External watches still pin the physical source. `subscriptions/source-pin.ts` recognizes older pins from the current or opposite supervisor slot with identical content and configuration; the first successful poll upgrades the pin without resetting the cursor. This is not an execution identity: runtime source checks, code consent and Vault grants remain independent.

## Page calls and resources

`NativeProductDomain` continues to own page tokens, fingerprints, consent, tool allowlists, bound
files, CSP and single-use documents. It forwards its original check closure to the native page
issuer. The issuer runs `ToolTask` under an original owned host task in the ordinary chat's tool
selection. It never fabricates an assistant message or broadens tools/modelTools. Page and root
proofs remain retained through native result acceptance. Revocation/disable can reject unaccepted
results but cannot undo a side effect already performed.

The existing native skill/template data loaders supply command catalogues, slash expansion and
completion. Completions insert text only, with revision checks; command dispatch and the native
inbox remain authoritative. `packages/core/src/core/system/plugins/resource-read.ts` supplies an actual native data-read
tool for the caller's declared skills/contained text references and exact templates. Its original
root/registration/selection proof must be retained through native result acceptance. It grants no
Bash, write, whole plugin/profile-root or general filesystem access. Keep child resource selection
explicit, and never expose a root's private profile through a child identity alias.

## Verification

All new workflow artifacts were authored UNRUN. Build/typecheck/test only in a parent-authorized
scratch checkout/profile. `packages/core/test/native-todo-workflow.e2e.mjs` imports the actual built
normal application and exercises authenticated Settings/code consent/Reload, native model tool
execution, tool confirmation, SQLite, page approval/tools bridge, revocation, disable and stale
source rejection. Only its model provider is synthetic. It intentionally fails when production
composition is absent; a registry fixture is not a substitute.

`bundled-plugin-resources.test.ts` proves native source/resource/managed-owner boundaries, not app
execution. `native-plugin-composition.test.ts` and `native-plugin-publication.test.ts` isolate the
resource/completion and maintenance contracts. Preserve existing genuine hidden-host/private
acceptance suites. Do not set `verifiedToolIngress` or advertise hidden composer/speech capability
merely because tests exist; the adopting parent must actually run them and report their outcomes.

## Runtime skills, MCP servers and prompts

- `registerNativePluginSkills(host)` / `registerNativePluginMcpServers(host)` (runtime
  `packages/runtime/src/plugin-resources.ts`) follow the provider registry pattern: one registrar per source
  incarnation, cleared on dispose, with change listeners for the host.
- `bindNativePluginRuntimeResources` (`packages/core/src/core/system/plugins/runtime-resources.ts`) mirrors them into
  `<profile>/plugin-runtime/` (cleared at startup and close): skill copies under
  `skills/<plugin>/<name>/`, appended to `agentPluginSkillPaths()` through the manager's
  `extraSkillPaths`, and one `mcp/<plugin>.json` per plugin holding its `mcp.json` servers (with
  `com.promi.mcp` metadata) plus registered ones. It syncs synchronously on manager publication so
  copies exist before skill refresh.
- `NativeConnections` merges those servers after the user's configuration (user names win). A
  plugin server stays `disabled` unless `plugin-mcp-servers.json` pins the user's choice to its
  plugin and definition digest; that choice replaces the per-reload connect prompt. The plugin
  files are part of the pinned configuration set. `POST /app/connections/:server/enabled` sets it.
- `promi.confirm` and `promi.interactive` are native plugin services. They resolve the original
  caller and use the interaction broker; unattended callers get `interactive: false` with nothing
  shown. `timeoutSeconds` closes an unanswered prompt as a "no".
- Tests: `native-plugin-runtime-resources.test.ts`, `native-plugin-mcp.e2e.mjs`,
  `native-plugin-confirm.e2e.mjs`.
