# Application supervisor

The repository production browser launcher owns a stable outer process and one replaceable application process. It keeps the public origin, password sessions, Tailscale owner check and lifecycle status available while the application is replaced. Development, Electron and compiled distribution launches do not offer these lifecycle actions.

## Independent recovery page

Open `/__supervisor` at the production browser origin for independent recovery and diagnostics. Its small HTML/JavaScript page is served directly by the supervisor, without React, an application build or a core connection. Settings and the app-wide connection error screen open it in a separate tab, preserving drafts in the existing page. The chat composer’s reconnecting state leaves the recovery link out. The launcher also prints its URL.

The public listener binds before saved application slots are validated, compiled or started. A failed first build, stopped core, invalid slot descriptor or malformed private status remains inspectable. Invalid private files stay in place until a person confirms Rebuild. Recovery can rename unusable metadata or build directories to sibling `.recovery-<id>` paths for inspection. Ownership acquisition and network/authentication setup still precede binding, so another live supervisor or unusable Tailnet configuration can prevent the listener from starting.

| Route | Role |
| --- | --- |
| `GET /__supervisor` | Independent recovery UI |
| `GET /__supervisor/assets/page.js` | Supervisor-owned UI code |
| `GET /__supervisor/api/status` | Lifecycle status, application availability, permitted actions and recovery fence |
| `GET /__supervisor/api/diagnostics` | Supervisor/core PIDs, profile availability, last application exit and last fatal host record |
| `POST /__supervisor/api/prepare` | Prepare a generation-bound lifecycle action |
| `POST /__supervisor/api/confirm` | Explicitly confirm and enqueue the action |
| `POST /__supervisor/api/cancel` | Cancel before stopping begins |
| `POST /__supervisor/api/interrupt` | During drain only: stop waiting and replace now, interrupting active work (human-only) |

The page and script contain no private state. The page offers the profile login without needing the core; all status, diagnostics and action API requests require that session. Tailnet owner checks apply to the entire namespace. Mutations also require same-origin JSON and short-lived confirmation. The previous `/__promi/lifecycle` routes remain a transitional API for already-loaded application pages; both route families invoke the same engine. The private core tool bridge retains its separate credential and loopback routes.

Every supported idle supervisor offers an action:

| State | Available actions |
| --- | --- |
| Healthy or ordinarily stopped with a known build | Restart, Rebuild, and Rollback when compatible |
| First build failed | Rebuild |
| Startup or publication fenced | Confirm Rebuild from local source |
| Saved metadata is unreadable | Confirm Rebuild to set aside the unreadable state |
| Another process holds the profile | Rebuild can retry. The lock must clear before it can start work. |

Request `?details=1` on the independent status or mutation routes for `profileOwner` (null or `{pid: number | null, runtime?: {instanceId, mode, surface}}`), `slotsError`, `runningPreviousVersion`, and an optional `fallbackNotice`. A null PID means the existing lock could not be verified. Runtime identity is best-effort and never grants ownership. The failed job includes `summary`, `failureKind`, and `logTail` (up to 60 lines of 1,024 characters each), plus `fallbackGeneration` when an earlier build was kept or restored. Without this query, state keeps the earlier strict shape so Settings still works when the running or fallback slot contains an older renderer. Fenced recovery is available through the human browser confirmation, alongside the explicit fresh launch command. The private core control bridge cannot initiate or confirm that recovery.

Diagnostics expose bounded structured exit/failure metadata and the fixed lifecycle progress messages. Compiler output, core stderr, readiness envelopes and credentials are not streamed to browsers; detailed output remains in the launcher terminal. A crash of the supervisor itself still takes down this page. An external launchd/systemd owner would be needed to restart that process; this change installs no service.

## What each action means

- **Reload resources** reconciles shared configuration, credentials and plugin discovery, then rebinds chat resources at their safe boundaries. It does not compile or restart the application. Shared settings are not isolated per chat.
- **Restart** uses the current compiled application again. It does not apply checkout edits.
- **Rebuild** captures local source, installs its locked dependencies in standby, compiles core and browser assets, then replaces the application. Missing packages may be downloaded. It never fetches or pulls Git source, changes the checkout installation, or selects newer dependency versions than the captured lockfile.
- **Rollback** selects a compatible saved build with its installation, never restores databases or transcripts. Compatibility is deliberately conservative: non-renderer source, dependency declarations and Node changes prevent rollback. Renderer-only changes can remain compatible. Do not describe this as recovery from an irreversible migration.

Settings → App → App & updates groups resource reload and lifecycle controls on one focused page. Lifecycle actions require confirmation before enqueuing an operation. The assistant interface also requires a separate human confirmation; a model cannot supply a confirmation flag itself. Chat shows the target generation before approval, but requests the short-lived supervisor confirmation only afterward. If the generation has changed while the dialog was open, the person must approve a new request. Enqueuing returns without waiting for the requesting turn to finish. Otherwise a restart requested by a tool would wait for the very turn waiting for the restart.

For an approved chat rebuild, the core journals the accepted job ID and the original chat identity in `chat_change_receipts`. The running or replacement core checks the private status endpoint after admission opens. Only the matching rebuild's terminal phase can settle its outcome; a superseded job is reported as unknown. Delivery uses a deduplicated host note with an urgent notification review, not a human message. No compiler output, credentials, confirmation or permission to rebuild is stored in the receipt. A browser-initiated build creates no chat receipt.

## Exactly two slots

`A` and `B` are physical directories; current and standby are roles recorded in a small atomic pointer. Builds never write to current or to the checkout's live `dist`/`out` directories. A candidate becomes current only after startup and health checks.

After a successful switch, standby contains the previous application. Starting another rebuild removes that older rollback copy before building its replacement. If that build fails, current remains unchanged, but the older rollback copy is gone. There is no generation archive. Job state and logs must also remain bounded.

The source snapshot includes local uncommitted and untracked files; it excludes generated output, dependencies and Git metadata from the source walk. Each new slot owns its installation. pnpm runs inside captured source, so workspace imports resolve that source and third-party packages resolve the slot's own `node_modules/.pnpm`. Runtime loader caches stay inside their owning slot but outside sealed source. Generated module-root caches, pnpm task bookkeeping and dependency-only residue from removed workspaces are omitted from source capture. Dependency skill links named `pnpm-*` under `.agents/skills` or `.claude/skills` are also omitted, including links recreated by installation; repository-owned skill files are retained. Other symlinked source remains unsupported.

Before compilation, the builder runs the checkout-pinned pnpm with `install --frozen-lockfile --prefer-offline --prod=false`. A stale or missing lockfile fails; Apply never updates it. The install uses pnpm's ordinary shared package store with `clone-or-copy`, an isolated linker and a project-local virtual store. Downloads are reused, while installed files remain independent of the checkout and other slot. pnpm still materializes each new installation; there is no supervisor-owned dependency cache or recursive package hashing. Install scripts follow the captured workspace's `allowBuilds` policy. Node and pnpm upgrades remain manual; automatic package-manager version switching is disabled.

Installation and compiler subprocesses share bounded diagnostics, cancellation and process-group cleanup. Failed jobs carry a redacted log tail. The summary classifies checkout, install, compilation, and startup failures. Compiler errors include the first recognized diagnostic even if later output fills the tail. The core readiness envelope stays outside diagnostic capture. The current application remains available until candidate compilation and scratch-profile boot checks pass. Cancellation is permitted during installation, compilation and drain; it waits for subprocess exit before clearing candidate files.

Dependency identities have an explicit policy version. Version 4 covers Node/platform/architecture and captured package manifests, lockfile, workspace configuration, npm configuration and patches. It records private installation ownership without claiming that package bytes are sealed. Existing copied generations (versions 1/2) retain their original recorded identity without rechecking package bytes. Existing checkout-linked generations (version 3) retain their links and declaration identity. No old installation or descriptor is rewritten. Conversion to version 4 is rollback-incompatible; the next two successful rebuilds replace both old slots. Until linked slots are replaced, stop Promi before changing the checkout's installed packages.

Source fingerprints detect edits during capture/build; a new candidate’s captured source, compiled output and dependency declarations are checked before publication. Saved builds are not rehashed on startup, restart or rollback. This is not an adversarial filesystem snapshot: trusted build/install scripts and the same OS user can change private files. Installed package trees are not recursively hashed. Node, host executables, launch-time environment and profile-loaded extensions remain outside the generation. Dependency changes still disable automatic binary rollback because private packages cannot reverse data migrations.

The running supervisor and its bootstrap dependencies are not replaced by Rebuild. Stop the launcher before installing into the checkout: the supervisor still uses that bootstrap installation, even after both application slots become private. To prepare application dependency changes while it runs, edit the manifests and run `pnpm install --lockfile-only --ignore-scripts`, then confirm Apply. This updates the lockfile without changing checkout packages. Relaunching the supervisor loads its new implementation but normally reuses the current compiled application.

## Fresh terminal startup

After finishing active work, saving unsent edits and stopping the existing launcher, run `pnpm start:tailscale:fresh` (or `pnpm start:fresh` for local browser). These repository-only commands load the latest supervisor and explicitly prepare a new build before application startup, even when a current slot already exists. They install the captured lockfile inside standby, just like Apply; the checkout's installation does not need to match application dependencies. The launcher itself must still have its bootstrap dependencies available. Normal start reuses its saved build without installing anything.

Fresh startup and a confirmed page rebuild preserve the current known-good generation while building. When capture, install, compilation, or the isolated boot check fails before the new version opens the profile, the supervisor keeps the current application serving or starts the known-good generation. A prior startup fence prevents that automatic fallback because the profile could already have migrated. After a replacement has opened the profile, automatic fallback still requires the existing compatibility proof and a certain publication pointer.

Fresh startup and confirmed recovery keep chats and settings. They preserve a validated current slot when only standby metadata is damaged. A corrupt pointer or current descriptor can cause the whole build tree to be set aside before a new build. Both routes require the existing profile owner to exit and keep any startup fence until successful activation.

## Drain before replacement

The lifecycle sequence is capture/install/build/check, close admission, drain, stop, await actual exit, start, health-check, publish. The application core inherits the launcher's profile-selection environment when it already selects
the supervised profile. Do not manufacture `PROMI_PROFILE_HOME` for an ordinary production launch:
that flag also relocates home-based discovery and deliberately excludes machine-level Agent Plugins.
Only an isolated probe or a distinct explicit host-selected profile introduces that override. Probes
also isolate shared resources and suppress the Main Chat greeting.

Before closing production admission, a freshly built candidate must start and answer health/drain checks against an empty temporary profile. This proves basic boot compatibility, not compatibility with every existing profile migration. Both the probe and replacement start with work admission paused; the replacement is unpaused only after publication. Admission must cover HTTP and protocol submissions, pending queue dispatch, automation/deferred/notification starts, extension-triggered turns and subagent spawn/resume. Waiting for a momentary idle count without closing these entry points is not safe.

Pending queued chat messages stay pending. Queued chat messages with uncertain delivery are not automatically retried. The renderer must not replay mutations on reconnect. Pi durable owns notification reviews and their recovery (`system/product-tools/notifications.ts`). The legacy SQLite review table is historical data; opening the metadata store neither claims nor replays those rows.

The private drain response groups active leases by bounded, non-sensitive work kind and age so the supervisor can explain what it is waiting for without exposing prompts or identifiers. Best-effort cache refreshes have their own one-minute request deadline: an unresponsive refresh is aborted and releases its admission lease instead of blocking replacement forever.

When both the running core and supervisor support bounded drain, current confirmation surfaces ask permission to wait at most 60 seconds before interrupting. Older clients and cores keep the unbounded policy; a legacy confirmation never authorizes automatic interruption. While admission is closed, active assistants see a request-only wrap-up notice on their next model request. The notice does not start a turn or appear as a user message. Settings and recovery show the countdown; history and drafts remain available.

Cancel is available before interruption starts and reopens admission. A person can also choose **Stop work now**. With bounded drain, at timeout or at an early stop the supervisor waits for the core to durably abort remaining replies and record a passive unread notice before replacing it. If the core cannot confirm interruption, the supervisor does not force-kill it and the update fails. The normal stop gives the supervisor's own child a further 15 seconds to exit; then it may force-stop that exact child. No queued message or interrupted reply is automatically replayed by the update workflow. Deferred tasks retain their existing recovery rules.

Ctrl-C reaches both the launcher and its core. Stopping the launcher during drain is not interrupted maintenance: the in-memory pause dies with the core, so it records **cancelled** and leaves no recovery fence.

The replacement must never run alongside the previous core against the same profile. The profile's single-writer lock remains authoritative. A hung shutdown or an unverifiable owner requires explicit operator recovery, not a second core or a signal to an inferred PID. After an ordinary core crash, confirmed lifecycle actions can recover the application once the profile lock proves there is no live writer.

## Security and browser generations

The host owns socket errors from acceptance through authentication, rejection and proxying. A reset browser connection or aborted core response closes only that request and its upstream; it must not terminate the supervisor. Closing the host, control server or core driver is idempotent. Overlapping cancellation and cleanup share one core-exit wait and send only one termination signal.

The existing password and Tailscale owner policies apply to the stable public endpoint. Lifecycle mutations additionally require same-origin JSON requests and short-lived, generation-bound confirmation. Jobs are serialized and confirm retries are idempotent. The supervisor accepts fixed lifecycle actions, not shell commands, paths or environment overrides supplied by a browser/model.

Browser WebSockets remain bound to the login that opened them. Both repository production and development proxies close the client and upstream when that session expires, and recheck before forwarding incoming data so a delayed timer cannot admit a late message. This does not abort work the core already accepted. A host `401 { error: "password_required" }` from app or lifecycle HTTP closes client protocol links and returns the renderer to sign-in without a page reload. Drafts are flushed before the workspace unmounts. Provider/Tailnet 401s retain their own errors; failed requests are never replayed after sign-in. These host changes require a manual launcher restart to take effect.

A confirmation receives its deduplication receipt only after status and runtime-registry acknowledgement succeed. Failed acknowledgement fences further operations and leaves the current application available when it is still running; a retry must not claim that an unstarted job was accepted.

The assistant uses a separate loopback control channel with a private launcher credential. The core captures the credential before tools are created and does not include it in renderer state or subprocess environments. Like the existing core bearer, this is not a security boundary against another process with the same OS account's privileges.

Assets belong to one generation. Old asset URLs must never silently return a different generation's content. Old pages cannot submit mutations or attach their old application protocol to a newly published generation. They must offer an explicit update flow rather than discarding drafts through an unconditional reload. Browser acceptance must verify Promi's reconnect/draft behavior, not merely DOM rendering.

## Crash recovery fence

Saved application source, dependency and output fingerprints are metadata, not startup gates. The launcher checks descriptor structure and owned paths, but does not rehash saved build bytes or compare their Node version to the current runtime. A saved build that cannot boot reports its actual startup failure. New candidates still have their output and source checked before publication. Rollback compares recorded compatibility fingerprints; it does not claim that locally modified saved bytes have been verified.

Unexpected fatal host exceptions are observed through Node's `uncaughtExceptionMonitor` and recorded in private `lifecycle/last-host-failure.json` with time, PID, phase, exception origin and a bounded error code. Arbitrary exception text, compiler output and credentials are excluded. The monitor does not catch the exception or keep an uncertain process running. Disk failure can prevent this diagnostic record; the write-ahead recovery fence remains the authority. Relaunch preserves an existing failure explanation instead of replacing it with only a generic recovery warning.

Before a core is started or a candidate is published, the supervisor durably writes
`lifecycle/recovery-required.json` in its private profile directory. It clears the fence only
after successful activation or a positively compatible recovery. An interrupted startup may
already have migrated data even when the pointer still names the old build. Relaunch therefore
keeps a stable failed status instead of guessing and opening that data with the old binary.

If a resume acknowledgement or later status/registry write fails after admission may have reopened, the supervisor retains that application process. It does not automatically stop or roll it back: queued or scheduled work may already be running. Further lifecycle actions remain fenced. The already-published generation stays reachable while its process is live so accepted work and human interactions can finish.

Confirm Rebuild on the recovery page to explicitly select local source after an interrupted startup. The terminal equivalent is `pnpm start:tailscale:fresh` or `pnpm start:fresh` after stopping the old launcher. Recovery preserves the profile and leaves uncertain migration fences in place until a successful activation. The person still resolves external ownership, unusable launcher directories and disk permissions. The supervisor never kills a process identified from disk or restores a database.

## Adoption and verification

Adopting supervisor code requires a manual stop and launch after the source is ready. Application dependency and maintained patch changes are then applied inside standby through confirmed Rebuild. Do not stop the conversation's live control process to adopt this implementation. No OS service is installed; launchd/systemd wrappers are deferred.

Before that first adoption, finish existing work and save drafts from old tabs: the unsupervised renderer does not know the new refresh protocol. The first supervised launch captures and builds its initial slot. Reload existing tabs once the application is ready.

Opening a page while the application is unavailable shows a host-owned loading page, including during the initial build. It checks again every two seconds and opens the requested page once the core is ready. Failed or cancelled startup shows a fixed explanation instead of refreshing indefinitely. API and asset requests retain their JSON error responses.

Read the runtime manifest, verify its PID, distinguish the outer process from the application generation, and check the profile lock before any recovery. A running manifest is not proof of a live process.

Use [the edit check](verification.md) for lifecycle/slot/security changes. Verify real scratch-core admission/drain and restart in the full gate before accepting supervisor behavior. On macOS use `TMPDIR=/private/tmp`. Keep patched-dependency verification separate from a running installation, with independent dependency files rather than links into its tree. The repository sets pnpm's `verifyDepsBeforeRun: false` so running scripts does not implicitly refresh dependencies or execute installation hooks. Preserve that setting in pre-patched scratch copies; older snapshots may need it set explicitly before verification. Candidate installation must use independent files and leave the live checkout untouched. A passing stub-compiler slot test is not evidence of a successful production build, Tailscale deployment or browser refresh. Record those acceptance gaps explicitly until tested with permission.
