# Application runtime

`dist/serve.mjs` is built from `packages/core/src/core/lifecycle/serve.ts` and calls
`openNativeApplication` in `packages/core/src/core/lifecycle/bootstrap.ts`. The explicit
`openPluginlessNativeApplication` is a restricted selection of that same composition,
never a fallback. Both retain the native profile format claim, locks, private SQLite,
real Harness, Models, product chats and authenticated transport. No AgentSession or
legacy package execution is used. Restricted mode reads persisted automation identities through
the same platform owner without binding an executor or starting timers. Scheduled returns use
Pi tasks and `scheduling/schedule-view.ts`; the older product SQLite tables are historical data only.

Normal composition installs reviewed compiled product/child/search/resource capabilities.
Optional portable native sources come only from the explicit distribution catalogue and
normal human-selected local installation. It never installs legacy aliases or copies a
live plugin. Initial inventory is passive: no source authority, import, network handshake,
microphone, voice download or service startup. Once the listener is ready, one ordinary
plugin publication loads code that needs no approval (built-ins, provider plugins) or that
the person approved before (`plugin-code-approvals.json`, bound to plugin, folder and content
digest), then connects the servers the person turned on in Settings → Connections
(`connection-approvals.json`, pinned to the exact definition and project file). Neither
step prompts: a server without a saved approval is listed as off. Code approval never prompts: it comes
from the person turning the plugin on in Settings (toggle or lifecycle activate/rollback/
restore) or confirming a chat's turn-on, and turning it off forgets it. It stays separate
from page, tool, credential and send consent.

Service controls use the settings row revision. A switch saves the approval for that definition and
can return while the handshake is pending. Reconnect preserves credentials. Sign-out has a separate
OAuth revision and explicitly clears them. The renderer handles `/connections` locally. An unchanged
inventory retains healthy connections across Reload. A changed shared configuration invalidates its
source guard and requires rediscovery. Pin host settings only for active discovery or explicit imports, not every candidate the adapter lists. The status tool exposes only fixed failure stages, never adapter error text. Startup admits up to three service handshakes concurrently.
For explicit interactive OAuth, check for a usable or refreshable login bound to the resolved URL inside the authorized host operation. Without one, offer Sign in before calling the adapter’s connection manager: handling a 401 there can otherwise trigger client registration before the user initiates sign-in. MCP OAuth uses [Vault](credential-vault.md) exclusively. The pinned `pi-mcp-adapter` patch supplies a per-provider store and awaits persistence before continuing. No OS/file fallback, legacy import, adapter cache or global environment override. Recheck the hook, manager, browser flow and refresh path on upgrades. Explicit OAuth waits for unlock; implicit OAuth without stored credentials can connect anonymously, but a challenge waits for user sign-in before registration. Client credentials remain noninteractive. Manual lock retires bound transports and sign-in attempts. Idle expiry retains only already authenticated service grants; it cancels pending sign-ins. Unlock retries only Vault-waiting rows under normal source/approval checks. Exercise this with the compiled `native-connections-oauth.e2e.mjs` workflow.

Ready tools publish in batches under the original maintenance and private authority checks.
If active replies keep a batch from entering maintenance, it can wait through up to 30 idle
windows (normally 15 minutes), yielding the lane between them. Only an idle timeout **before**
the mutation can renew this wait. Never repeat the handshake, install or rebind on this path.
Disable and source replacement revoke authority immediately; a cancelled registration drops
out before another window.

Shared skills and prompt templates are optional, externally managed read-only discovery
roots, not directories the launcher creates or repairs. Missing roots stay absent; links
escaping the approved shared boundary remain unavailable to their existing resource
readers. Profile-private skills/prompts and writable workspace, artifact, task, runtime
and state directories retain strict canonical-path, ownership and mode admission.

Anthropic accounts and API keys use the native model provider. Existing v1 conversation-memory workers settle as aborted on restart.

`/reset [handoff]` uses the actual native reset/queued-reset API, retaining history and identity.
A failed publication retains its exact issued maintenance lease and nominal schedule pin.
Authenticated Settings Reload or /reload may retry under that same owner after actual work
drains. Only the compiled scheduler’s receipt-bound parked metadata roots may remain under
the genuine shared quiescence proof; other native work and permission attempts still block. It never unpauses a supervisor/other owner,
and connection startup remains deferred while an independent pause persists. Native task approvals
and durable work are not cancelled to manufacture idle.

Reload owns one admission/drain/publication/rebind boundary, including config and credential
refresh. It preserves the same judge, schedule, until, root and private owners. The actual
scheduler’s future prepare/maintenance-retry deliver roots can remain only under its nominal
retry fence and the same runtime-bound publication proof, also checked by the plugin manager,
service rebind/recovery and judge refresh. No arbitrary sleeper or active callback is ignored.
Sources and tasks are never revoked or withdrawn merely to manufacture an empty graph. Native commands enter through human authenticated
message HTTP, not model tool context. Completion is read-only and never executes commands.

Shutdown is different: stop ingress, close the actual native Harness preserving pending
work, await its actual `closed`, then dispose bound sources/resources without inspecting
idle or rebinding a closed runtime. `NativePluginManager.disposeAfterRuntime` requires the
same bound Harness. Pending future waits must survive profile close/reopen. `startPaused`
keeps admission and automatic runtime/automation resume stopped until the launcher resumes.

Restricted until uses the actual compiled platform machine, adapters, stable source-owned
schedule product, authority and all-channel result sanitation. Its source owner denies
model use before ordinary root/child fallback. Current adapter availability is narrower than
legacy arbitrary root tools; consult live tool schemas. Local dictation remains unimplemented.
Hidden audio host ingress remains release-gated until its real acceptance suites run.

Verification is plain Node/scratch profiles, never an app/window launch. Run typecheck and
unit/component suites, build, then the real native Todo/resources/page, children/temporary,
audio/private, connections, platform/until/lifecycle and shutdown/reopen workflows. The
shutdown workflow is `packages/core/test/native-application-shutdown.e2e.mjs`; only its model
provider is synthetic. Source presence and authored tests are not passing acceptance evidence.


The scheduled-progress workflow in `packages/core/test/native-scheduled-progress.e2e.mjs` uses
the built scratch core, authenticated client, and a scripted judge provider. It runs the real
five-minute minimum interval and verifies wake delivery, activity progress, and code rejection.
