# Unified browser and Electron supervisor plan

Status: agreed design, pending implementation. Decisions recorded on October 11, 2026.

Production browser and repository Electron launches will share one lifecycle implementation. A stable plain-Node supervisor will own the replaceable core and, in Electron mode, the replaceable desktop application. Electron may briefly close and reopen during replacement. This allows a local Rebuild to apply core, renderer, Electron main-process, and preload changes together.

The supervisor itself remains outside the replaceable generation. Changes to its implementation or installed dependencies still require manual launcher adoption, as they do for the current browser supervisor. See [Application supervisor](supervisor.md) for the existing build, drain, security, and recovery rules.

## Agreed product decisions

| Question | Decision |
| --- | --- |
| May Electron close and reopen? | Yes. A short interruption is acceptable so the complete application can be replaced. |
| What happens to unsaved work? | Preserve composer drafts and prepared attachments through the existing draft-save mechanism. Ask the user to save or explicitly discard other unsaved edits before closing. Automatic restoration of arbitrary forms and canvas edits is outside the initial scope. |
| Should a crashed application restart automatically while the supervisor remains running? | No, initially. Keep status available and require an explicit recovery action. |
| Should the next launch automatically roll back after any crash? | No. Retry the current build after an ordinary crash or power loss, subject to ownership and recovery checks. Automatic rollback is limited to a clearly identified failed replacement whose compatibility is proven and whose publication and activation state is known. |

## Process ownership

```text
Stable Node supervisor
  ├─ lifecycle state, confirmations, build slots, recovery
  ├─ replaceable Node core
  └─ Electron adapter
       └─ replaceable Electron application
            ├─ window and native capability callback
            ├─ preload
            └─ renderer
```

The browser adapter keeps the public HTTP or HTTPS endpoint alive across replacement. The Electron adapter manages desktop startup, draft-save acknowledgements, graceful shell exit, native callback discovery, and reopening the selected generation.

Use the same supervisor implementation for both launch modes, with one owner and one core writer per profile. This does not introduce simultaneous browser and Electron cores against the same profile. Connecting multiple surfaces to one shared instance would be a separate feature.

Electron main will no longer independently start, stop, or recover the production core. The outer supervisor owns both child processes and waits for their actual exit. Electron retains ownership of its window, permissions, and narrowly scoped native capabilities. Chat operations continue through the production HTTP and Pi WebSocket surfaces.

## Restart and rebuild behavior

Restart uses the selected compiled generation. Rebuild captures local tracked and untracked source, installs locked dependencies privately in standby, compiles, checks the candidate, and replaces the application. It does not fetch source. The browser implementation already uses this installation policy with pnpm cache reuse. Rollback selects a retained compatible generation and never restores databases or transcripts. Supervisor and toolchain adoption remain manual.

The replacement sequence is:

1. Build and check the candidate while the current application remains usable. Check the core against an isolated empty scratch profile before production admission closes.
2. Require an explicit save-or-discard decision for other unsaved work. Check that the desktop renderer can preserve composer drafts and attachments before proceeding.
3. Close admission and drain active work, including turns, subagents, pending interactions, and background operations. Retain queued messages without replaying uncertain delivery.
4. Temporarily freeze renderer editing and perform the final draft-and-attachment save. Require an acknowledgement so edits made during draining are included; a failed acknowledgement must stop replacement before shutdown. Stop the current core and await its exit. Stop Electron gracefully and await shell exit before opening its replacement.
5. Start the selected Electron shell in a loading state and obtain its native callback endpoint through an authenticated handshake. Start the new core with admission paused and the correct desktop environment and callback configuration.
6. Verify core health and the desktop handshake, publish the selected generation, and resume admission. Open the matching renderer and restore its saved draft state.

Cancellation remains available only before stopping begins. A hung shutdown is not permission to force-kill user work or start a second writer. Reopening should preserve the selected conversation and window state where practical; it should not unnecessarily steal focus.

## Startup loading

Show a small loading view while the selected core starts. It displays supervisor progress and offers a fixed explanation when startup fails. Application UI loads only after readiness succeeds.

The browser host now exposes an independent `/__supervisor` recovery page and API, documented in [Application supervisor](supervisor.md). Reuse that lifecycle state and action contract for Electron recovery instead of adding a second engine.

If the initial launch has no compiled desktop generation, a minimal bootstrap shell is needed to display build progress. It belongs to the stable launcher and must not open the production profile or expose ordinary chat/native capabilities. Avoid requiring an application generation before the loading screen can exist.

During Rebuild, keep the current workspace visible until replacement begins. Closing the old shell then reopening the new shell is expected. Do not silently reload a renderer before its unsaved-work handling completes.

## Recovery on the next launch

| Recorded previous state | Startup behavior |
| --- | --- |
| Clean shutdown | Start the selected current build. |
| Ordinary crash, abrupt termination, or power loss after successful activation | Start the same build once ownership checks prove no prior writer remains alive. A crash alone does not establish that the build is defective. |
| Clearly identified replacement startup failure | Automatically restore the retained previous build only when compatibility is proven, no old writer is alive, and publication and activation state are known. |
| Possible data migration with no proven compatible recovery, uncertain publication or activation, or malformed private state | Keep the recovery fence and show an explanation. Require manual operator recovery. |

Persist enough state to distinguish an interrupted build, attempted replacement startup, successful activation, and deliberate shutdown. The existing status, slot pointer, and recovery marker are the starting point, but they must not be treated as a complete desktop recovery record without extending and verifying the contract.

Never infer permission to remove a recovery marker from a crash flag alone. Once activation may have admitted work, preserve the existing rule against automatically stopping or rolling back an uncertain live process.

Compatibility stays conservative. Renderer-only changes may qualify; changes to core, main/preload source, dependency declarations, or runtime generally do not under the current fingerprint policy. New build installations are independent, while installed package bytes are not sealed. A compatible rollback changes binaries only. No database or chat restoration is performed.

## Implementation boundaries

### Shared lifecycle engine

Keep confirmations, serialization, drain sequencing, slots, health checks, recovery fences, and bounded status in one implementation. Replace hardcoded web startup assumptions with explicit host configuration. Separate the fixed orchestration rules from browser and Electron presentation and process adapters.

Relevant existing modules:

- [lifecycle-supervisor.mjs](../../apps/desktop/scripts/lifecycle-supervisor.mjs)
- [lifecycle-process.mjs](../../apps/desktop/scripts/lifecycle-process.mjs)
- [lifecycle-slots.mjs](../../apps/desktop/scripts/lifecycle-slots.mjs)
- [lifecycle-control.mjs](../../apps/desktop/scripts/lifecycle-control.mjs)

### Desktop generations

The current slot builder captures source but compiles and seals only core and browser renderer output. Add a desktop build target that includes Electron main and preload artifacts. Validate all required outputs before promotion. Record the build target and relevant runtime identity so browser and desktop artifacts cannot be confused.

Keep the supervisor outside the generation. Keep Node and Electron runtime/dependency compatibility explicit. The installed Electron runtime is not upgraded by local Rebuild.

### Renderer transport and generation checks

Electron currently discovers a raw core connection through preload, while browser clients use the stable proxy. Electron must gain the same rejection of stale renderer mutations and protocol attachments after replacement.

Prefer reusing the host proxy and lifecycle HTTP contract where practical. Any preload alternative must expose only typed status, prepare, confirm, cancel, and connection capabilities; no arbitrary commands or filesystem paths. Private lifecycle credentials remain outside the renderer.

Choose a stable renderer storage origin across launches and generations so saved drafts do not disappear when a temporary server port or asset directory changes. Retain Electron's sandbox, context isolation, password gate, strict navigation policy, and deny-all permission handling.

Remove the hardcoded unsupported Electron status from Settings once a real host capability exists. The model-facing `self_lifecycle` tool can continue using its private loopback channel and human confirmation cards. It must enqueue and return rather than wait for its own turn to drain.

### Electron lifecycle and native tools

Replace production use of the existing Electron `CoreSupervisor` and its automatic crash loop. Its five-second force-kill behavior conflicts with the new supervisor's maintenance policy.

Update the repository Electron launcher to manage the stable owner rather than treating every Electron child exit as the end of the whole launcher. Distinguish intentional replacement, user quit, shell failure, and supervisor shutdown. Preserve single-instance behavior across shell handoff and update the runtime registry with supervisor, core, shell, generation, and phase information as needed.

Refresh the native callback capability whenever Electron is replaced. Candidate checks must not accidentally inherit a live desktop callback or use the production profile.

## Scope and verification

Implement repository production Electron support first. Development continues using watchers and HMR. Packaged Electron can reuse lifecycle policy later, but its source-free bundle cannot perform checkout Rebuild; release installation and runtime distribution need a separate design.

Before acceptance, verify these product workflows:

- A local rebuild applies core, renderer, main, and preload changes from one generation.
- Active work drains, pending messages remain pending, and uncertain mutations are never replayed.
- Composer drafts and attachments survive shell replacement; declining to save or discard other edits prevents shutdown.
- Native callbacks and authenticated renderer connections bind to the replacement shell and core.
- Old renderers cannot mutate or attach to a newly published generation.
- Clean startup, ordinary crash recovery, compatible failed-update rollback, and uncertain-state recovery fencing follow the table above.
- Startup and failure loading views work before the full application is ready.
- No second core writer or duplicate Electron shell appears during replacement.

Use real scratch-core workflows and focused deterministic unit tests, then run the repository's required typecheck and test commands. Desktop acceptance requires an explicit temporary invitation to launch Electron; repository instructions prohibit launching it otherwise.

## Electron API references

[Electron app relaunch](https://www.electronjs.org/docs/latest/api/app#apprelaunchoptions) schedules a new instance after the current one exits; it does not replace the shared lifecycle orchestration.

[Electron utility processes](https://www.electronjs.org/docs/latest/api/utility-process) are an alternative child-process mechanism when supervision runs inside Electron. The selected outer plain-Node design avoids depending on Electron's `process.execPath` for core and build children. [Electron fuses](https://www.electronjs.org/docs/latest/tutorial/fuses) document the separate constraints around `ELECTRON_RUN_AS_NODE`.

[Electron protocol handling](https://www.electronjs.org/docs/latest/api/protocol) offers a possible stable application origin if the transport design needs a custom scheme. Its API requirements still need checking against the repository's pinned Electron version before implementation.

[Electron automatic updates](https://www.electronjs.org/docs/latest/api/auto-updater) cover packaged release installation. The built-in macOS updater requires signing; the current repository packaging disables signing. Packaged update support is deferred.
