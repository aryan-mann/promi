# Things to improve

A living backlog of unresolved product, architecture, reliability, security, and maintainability work.
Keep this file about current problems only: remove an item when it is fixed instead of preserving a
history here. Git already keeps the history.

## How to Prioritize

1. **Make every chat action feel immediate.** Prioritize anything that shortens or clarifies the path from opening a chat, switching chats, or sending a message to seeing useful content and being able to interact. This includes attachment latency, cold runtime creation, reconnects, background-chat concurrency, progressive rendering, and diagnostics for slow or stalled opens.
2. **Protect user work and preserve trust.** Fix anything that can lose, overwrite, misroute, expose, or silently discard conversations, drafts, files, credentials, settings, or runtime state.
3. **Remove structures that repeatedly create correctness bugs.** Favor changes that establish one clear owner for session lifecycle, server state, navigation, mutations, and process boundaries.
4. **Improve high-frequency workflows.** After chat speed and correctness, improve the sidebar, composer, canvas, settings, search, model selection, and automation flows people use repeatedly.
5. **Polish and cleanup last.** Styling consistency, deduplication, naming, and low-risk simplification matter, but should not displace measurable responsiveness, reliability, or security work.

When two items compete, use the earlier rule. Within a rule, prefer the change with the best ratio of
user impact to implementation and regression risk.

## Top priority: isolate sandboxed Bash execution between chats

Promi currently serializes every sandboxed Bash command through one process-wide queue because
`@anthropic-ai/sandbox-runtime` keeps its configuration, filesystem policy, network proxy,
credential masking, initialization, and cleanup state in module globals. This prevents two chats
with different trust policies from safely using the in-process `SandboxManager` concurrently, but
it also creates severe cross-chat head-of-line blocking. A long command in one chat can prevent an
unrelated chat's command from starting; historically, stopping the waiting chat then remained
blocked behind the first command until the transport timed out. Abortable queue waiting fixes that
specific lockup but does not remove the underlying global bottleneck.

Replace the in-process global queue with a core-owned sandboxed-Bash supervisor:

- Run each command in a separate Node worker process so it receives an independent
  `SandboxManager` and the exact read/write roots and credential policy of its owning chat.
- Allow bounded concurrency across chats, initially up to four workers globally and one active Bash
  command per chat. Schedule additional work fairly and make every queued request cancellable before
  it starts.
- Stream command output back to Pi without losing existing truncation and full-output behavior.
  Validate every parent/worker message with a core-local Zod schema and never place credentials in
  process arguments or logs.
- Stop must kill the command's complete process tree promptly. If worker initialization, execution,
  or sandbox reset fails to settle within a short grace period, force-terminate that worker and fail
  closed without wedging the core or another chat.
- Abort only the affected worker when trust or credential policy changes. Core shutdown must reject
  queued work, stop all workers, and leave no orphaned processes.
- Emit the worker as a sibling core build entry and verify it is included in CLI and Electron
  distributions. No renderer, public protocol, Settings, or database changes should be needed for
  the initial fixed concurrency limit.

Required evidence: run long commands concurrently in two chats with disjoint trusted roots; prove
neither can access the other's roots; stop one and observe its process tree exit while the other
continues; cancel a queued command without spawning it; force a worker failure without affecting the
core; and verify the packaged Linux and macOS applications can locate and execute the worker.

## Chat responsiveness and connection reliability

### Local connection telemetry and diagnostics

- Persist a bounded, local-only history of chat-open attempts. Record an attempt ID, session ID,
  protocol generation, reconnect state, cache hit, previous-release wait, `RemoteSession.open`, first
  matching snapshot, first render, total duration, outcome, and error category.
- Record all outcomes: `ready`, `failed`, `superseded`, and `stalled`. Successful timing alone cannot
  diagnose false or prolonged loading states.
- Correlate renderer attempts with core runtime acquisition: `active`, `parked`, or `cold`, including
  cold-runtime phase timings.
- Add Settings → Diagnostics with recent slow opens, p50/p95, dominant phase, reconnect counts,
  failures, superseded attempts, and copyable content-free diagnostics.
- Never record prompts, transcript content, credentials, tool arguments, or remote telemetry.

### Session opening and switching

- Extract the `PiClient` connection/reconnect lifecycle from `apps/desktop/src/renderer/App.tsx` into
  a dedicated connection manager or hook with independently tested backoff, replacement, and cleanup.
- Extract active-session opening, creation, caching, navigation fencing, and disposal into a session
  manager. `App.tsx` should consume a narrow active-session view instead of coordinating refs, React
  state, transition ownership, cache eviction, and URL state itself.
- Expose `PiClient` and `RemoteSession` snapshots through a small external store and
  `useSyncExternalStore`. Do not model live session leases or streaming transcript state as TanStack
  Query data.
- Keep the five-session renderer cache, but measure its hit rate, cold-open rate, memory use, and time
  saved before tuning the limit.
- Add integration coverage for opening A → B → A while A is generating, reconnecting during a switch,
  and multiple clients trying to open the same cold chat.

### Sending and interaction readiness

- Keep submission, rewind/replay, notices, drafts, and other transient operation state keyed by
  session ID. New operation state must identify the owning session rather than introducing another
  global boolean.
- Replace Transcript's remaining `branchActionsDisabled` boolean with a discriminated reason so the
  UI can explain whether an action is blocked by generation, attachment, reconnect, profile mode, or
  another branch operation.
- Add component-level race tests for: send in A then switch to B; rewind A then switch; archive/delete
  while navigating; and a background interaction appearing while another chat is active.

## TanStack Query and renderer data ownership

### Fix the default freshness policy

- `apps/desktop/src/renderer/main.tsx` currently gives every query `staleTime: Infinity`. That is
  correct for revision-invalidated app-state sections but unsafe as the global default. Use a finite
  default and opt stable resources into infinite freshness explicitly.
- Chat search currently inherits infinite freshness. Give it a short stale time or invalidate the
  `chat-search` query namespace whenever the chats revision advances.
- Review command argument completions and other queries that inherit the global policy. Each
  resource should declare its own freshness and invalidation contract.

### Standardize query definitions

- Move the inline session-command query out of `App.tsx` into a
  `sessionCommandsOptions(connection, sessionId)` factory.
- Move Composer's inline slash-argument completion query into a factory keyed by session, command,
  and prefix.
- Keep using query-option factories for chat search, app-state sections, history, trajectory, canvas
  files and compaction summaries.
- Give every query namespace one canonical key factory. Mutations and Socket.IO invalidations should
  never construct ad hoc variants of the same key.

### Narrow subscriptions and centralize mutation policy

- Keep one top-level Socket.IO revision subscription, but let leaf components read section queries
  with module-scope `select` functions. Avoid assembling and passing the full `CoreAppState` when a
  component needs one field.
- Extract a small `useCoreMutation` helper that closes over the connection and declares affected
  resource sections. Do not use one indiscriminate global invalidation for every mutation.
- Use optimistic cache updates with rollback for rename, tags, archive, restore, and unread state;
  retain server revisions as the authoritative confirmation.
- Do not await redundant refetches when the mutation result or Socket.IO revision already provides a
  safe immediate update. Measure before removing defensive invalidations.

### Keep non-server state out of Query

- Do not put `RemoteSession`, streaming transcript folds, navigation transitions, interaction
  promises, theme, panel sizes, composer drafts, or unsaved canvas edits into TanStack Query.
- Introduce an injectable draft repository for locally authored state. Use IndexedDB for image
  attachments and potentially large file drafts; plain text drafts may remain in local storage.
- Preserve revision information with file drafts so an external file change causes an explicit
  conflict instead of an overwrite.

## Renderer structure and maintainability

### Split application-sized components

- `apps/desktop/src/renderer/App.tsx` is roughly 1,600 lines. Split it into connection management,
  active-session management, chat mutations, routing, and a thin shell.
- `ChatList.tsx` is roughly 1,100 lines. Extract Settings as a sibling feature, then split chat groups,
  chat rows, organization dialogs, and per-chat trust management.
- `Composer.tsx` is roughly 800 lines. Separate message input/attachments, slash completion,
  context/cost presentation, and send/stop controls.
- Reduce prop drilling through `Transcript` → groups → rows. Session-specific mutations should live
  near the row that invokes them or behind a narrow feature context.

### Settings and navigation

- Render Settings outside the `<nav aria-label="Chats">` landmark.
- Let Settings leaves own their TanStack queries and mutations instead of receiving workspace,
  config, trust, and theme state through `ChatList`.
- Replace local `saving...` booleans that mirror mutation state with `mutation.isPending`.
- Give relative timestamps one shared ticker or render a stable absolute timestamp in `title`; a
  direct `Date.now()` call during render does not update itself.
- Distinguish why New chat, Personalize, search, and context actions are unavailable instead of
  routing unrelated conditions through one `busy` boolean.

### Styling

- Split the roughly 5,800-line `styles.css` by feature: tokens, shell, sidebar, transcript, composer,
  canvas, settings, and interactions.
- Preserve the existing theme tokens and class names during the split; do not combine this with a
  framework rewrite.
- Consolidate duplicate selectors and replace unexplained pixel offsets with named layout variables,
  especially title-bar/traffic-light and sidebar geometry.
- Keep Electron drag and no-drag regions explicit through shared utility classes.

### Smaller renderer cleanup

- Replace deprecated `document.execCommand("copy")` fallbacks with the supported clipboard path and a
  clear failure state.
- Guard theme and URL initialization against missing browser APIs or malformed locations.
- Keep transcript group item arrays immutable so memoized rows can rely on identity changes.
- Separate transient cache-miss presentation from the conversation-cost popover instead of using one
  notice as the label for another feature.

## Core session lifecycle and architecture

### Establish one runtime ownership subsystem

- Move `active`, `background`, `parked`, acquisition claims, and identity-safe release/disposal out of
  `PromiService` into a `RuntimeRegistry` or `SessionLifecycle` module.
- Make the registry the only code allowed to transition a runtime between cold, active, background,
  parked, and disposed states.
- Keep per-session acquisition claims and runtime identity checks covered by service-level tests, not
  only unit tests of the claim set.
- Define and test delete/reset semantics while a prompt or background delivery is being accepted or
  executed: force-cancel, wait, or return `session_locked`.

### Split runtime construction

- `PromiService.createRuntime` still assembles providers, extensions, tools, trust, callbacks, model
  policy, and lifecycle in one large method. Split it into runtime factory, extension assembly, tool
  policy, and callback wiring.
- Keep session-kind policy declarative enough that the profile/chat/automation tool and extension
  differences can be reviewed without reading the full factory.

### Make disposal and reload failure-safe

- Guard the deferred `agent_settled` reload against disposal and retain a timer handle that is cleared
  during runtime disposal.
- Wrap runtime disposal so listener cleanup and `onDispose` execute even when the inner Pi session
  throws.
- Use `Promise.allSettled` or equivalent cleanup aggregation for shutdown and multi-runtime eviction;
  one failed disposal must not prevent registry cleanup.
- Report parked-runtime reaper failures through bounded diagnostics instead of discarding rejected
  promises.
- Give onboarding reset an explicit lease-invalidated signal so attached clients know to reopen.

### Session storage and Pi AgentHarness migration

- Treat the legacy Pi `SessionManager` full-file replay as the immediate large-chat problem. Promi's
  trajectory endpoint currently opens and parses the complete JSONL before selecting a bounded live
  window, so a large file can block the core even though the renderer receives only recent items.
- Implement an interim Promi trajectory reader that scans backward from the current leaf, follows the
  active `parentId` chain, and stops after the live turn/item window is satisfied. When compaction is
  involved, honor a self-contained retained tail or continue to the legacy `firstKeptEntryId`; never
  stop at an unrelated compaction from an abandoned branch.
- Keep the interim reader narrow and read-only. Pi's legacy runtime still needs complete history for
  tree navigation, labels, extension state, branching, and old compactions, so do not globally make
  `SessionManager.open()` discard the prefix. Profile the remaining full runtime hydration separately.
- Evaluate moving Promi soon to Pi's `AgentHarness` with
  `@earendil-works/pi-session-backend-sqlite-node` rather than designing a Promi-specific transcript
  database. Pi's SQLite backend, transaction model, branch indexes, conformance suite, shared-container
  support, and coding-agent v3 import are the intended long-term foundation.
- Treat that migration as a gated architecture spike while AgentHarness storage format 4 remains
  pre-stabilization and coding-agent/remote presentation integration remains experimental. Require
  parity for Promi's PiServer/RemoteSession behavior, plugins and tools, queueing, interruption,
  compaction, branching, history, reconnects, and existing-session import before changing the
  authoritative store.
- If SQLite becomes authoritative, derive its location through `createAppPaths()`, preserve scratch
  profile isolation, keep product metadata ownership separate from session storage, and retain a
  supported JSONL import/export path.

### History and durable state

- Validate history cursors and return a typed error for an unknown cursor instead of silently ending
  pagination.
- Build an ID-to-index map for long archived transcript windows rather than repeatedly calling
  `indexOf` while paging.
- Add migration and corruption tests for SQLite schema upgrades, missing transcript files, duplicate
  profile rows, malformed imported metadata, and crash recovery from WAL.

## Core state, HTTP, and process boundaries

### Split transport-sized files

- Split `packages/core/src/websocket-listener.ts` into authentication, state, session, canvas,
  settings, and automation route handlers over shared parse/respond helpers.
- Split `packages/client/src/index.ts` into connection, state, sessions, canvas, settings, plugins,
  and automations modules.
- Split `packages/protocol/src/core.ts` into domain schema modules with one public barrel export.
- Keep server routes, client methods, and protocol schemas mirrored by resource so boundary changes
  are easy to trace end to end.

### Tighten HTTP and WebSocket boundaries

- Use `Authorization: Bearer` for ordinary fetch requests instead of placing the token in every URL.
  Retain query authentication only where the browser transport cannot set headers, and document why.
- Validate decoded session IDs at the HTTP boundary for length and allowed shape.
- Map Zod boundary failures to stable client-facing 400 messages instead of returning raw schema
  internals.
- Restrict core connection URLs and bind hosts to the intended loopback/tailnet architecture at the
  protocol and listener boundaries.
- Validate outbound section envelopes in development so schema drift fails at the source rather than
  in the renderer.
- Give the Electron capability server request/socket timeouts and validate every callback result on
  the core side.

### Brokers and shutdown

- Normalize interaction cancellation so abort, session disposal, and explicit cancel use one typed
  completion shape.
- Clear and republish interruptible operations during shutdown even when a tool ignores its abort
  signal.
- Make app-state snapshot generation defensive when the profile row is unavailable; unrelated
  interaction/config changes should not fail because one section cannot be built.

## Security, trust, and sandboxing

- Constrain `promi_evidence_write` to the evidence directory bound by the parent request rather than
  the entire trusted write union.
- Add sandbox regression tests for symlink and hardlink escapes across every direct filesystem tool,
  not only `read`.
- Treat sandbox reset/teardown failure as a tool failure. Never continue against a potentially stale
  sandbox configuration.
- Make disabled sandbox mode genuinely preserve the host `HOME`, environment, network, filesystem,
  and multiplexer variables; do not leave it half-synthetic.
- Validate or separate flag-like Herdr arguments before executing Herdr outside the sandbox, and
  return a failure when a Herdr process times out.
- Re-read configuration after a model confirmation before applying `self_config_update`, so a stale
  dialog cannot overwrite a newer Settings change.
- Validate Electron capability responses with the operation's Zod result schema.
- Collapse trusted roots subsumed by a newly added parent and explain the effective widening in the
  confirmation dialog.
- Avoid revealing whether an untrusted path exists by using one denial shape for missing and
  out-of-trust paths.
- Pass a minimal environment to host credential helpers such as `gh auth token`.
- Allow only `http:` and `https:` external navigation in Electron and deny top-level navigation away
  from the renderer origin.
- Build the Electron core child environment from an explicit allowlist instead of forwarding every
  parent environment variable.

## Plugins and models

- Do not materialize empty model configuration when a plugin setting means “Use chat model.”
- Investigate and remove stale “No enabled model provider is available” warnings after a provider has
  become usable.
- Keep package skill lifecycle tied to add-on activation, with profile skills retaining collision
  precedence and package files remaining read-only.
- Todo board is now one `todo_board` tool (`kind`: list, get, add, update, rank, delete,
  add_section, update_section, delete_section); `move` and `archive` folded into `update` with several
  ids. Changes report only the touched cards; `list` alone returns the board. The page now uses
  `threads` (new `conversation_ids` on `list`) for linked chat titles, `notify to=new` to start a chat
  about a card, and `present` for files. Live-test on 7331: the page will ask for approval again (its
  content and tool list changed), linked chat titles, "start a chat" (needs the user's approval
  outside Main Chat), undo, and the edit dialog. Plugin tests in `tests/extension.test.mjs` and
  `native-todo-board.test.ts` still use the old tool names.

- Web search: `web-search.json`/`$PI_WEB_SEARCH_CONFIG` removed (the plugin's `model` setting is the
  only search-model choice); provider errors now give the redacted reason; `url_context` and
  `web_search` descriptions say when to use them, and calling `url_context` where it's hidden explains
  why. New `read_url` (`src/native-web/read-url.ts`): public pages as Markdown through Jina Reader
  (default), Defuddle or markdown.new, chosen by the plugin's `readUrl` setting (`off` removes it);
  refuses private/local hosts, pages 30k characters with `offset`, 10-minute cache. Keyless Jina was
  refusing github.com ("anonymous access blocked") on 2026-11-26 (gone again on 2026-11-27). Added an
  optional Vault `apiKey` ("Jina API key") on the plugin: core service `promi.web.jina-read`
  (`src/native-private-connectors/jina.ts`, allowlisted in `plugin-private-policy.ts` as POST
  `https://r.jina.ai/` with Bearer) reads with the key and never opens a dialog; any failure falls back
  to a keyless read with a note. Limits from the private JSON transport: 1 MB responses, only
  Accept/Content-Type headers, no error reason on 4xx. Not live-tested with a real key yet. Follow-up:
  Defuddle fallback on a Jina 403. Tests: the web e2e still writes `web-search.json`.

## System prompt pass (pending tool cleanup)

Tool changes made without touching prompts or docs yet. Update guidance, product docs and tests together.

- `ls`, `grep` and `find` are no longer in the native root chat's always-visible tools
  (`ALWAYS_VISIBLE_MODEL_TOOLS` in `native-bootstrap.ts`); they stay registered for codemode and
  until checks. Guidance should point file search at `bash` (`rg`, `find`).
- A chat's folder access is now the `chat.trusted_directories` setting through `self_config_read`
  (`get` shows every reachable root) and `self_config_update` (`modify` with `add`/`remove`,
  confirmed by the user). Global folders stay `core.trusted_directories`. Guidance and
  `promi://configs/` docs should describe this instead of `trusted_directories`/`modify_trusted`,
  which the native core never registered. The older core still has those two tools.
- Native chats now use the fixed `search_tools`/`read_tools`/`call_tools` gateway
  (`packages/runtime/src/tool-gateway.ts`) instead of Pi's `tool_search`, which changed the provider
  tool list mid-chat. `search_tools` has `search`, `list` and `lookup` modes; `call_tools` refuses a
  hidden tool until `read_tools` returned its current definition in the current context (a
  compaction or reset clears reads; offered tools need no read). Only the tool names in the
  `promi_tool_use` section and native "Tool Exposure" prompt were swapped; rewrite that guidance
  properly. The refusal path is untested live because models comply with the descriptions.
- Chat tools are now `threads` (list/search/read), `this_thread` (this chat's title, description,
  emoji, tags, archive, project, snooze and links; Main Chat may name another chat), `notify`
  (`to`: chat/parent/project, or `new` to start a chat, replacing `threads_write create`),
  `ask_questions` (was `ui`) and `present` (was `present_item`, flat `{kind, path}`).
  `threads_write send` and `chat_resources` are gone, and `chat.title/description/tags/archived`
  left the settings tool. Only names were swapped in the native prompt sections; rewrite the Chat
  Organization, Chat Resources and acceptance-gate text properly, and update
  `product-docs/features/chats.md` and `projects.md`, which still name the old tools.
- `present` should grow web links and HTML pages (needs new canvas kinds).
- Waiting is now `wait` (blocking: `seconds`, `subagents`) and `schedule` (non-blocking: `after`,
  `at`, `until`, `list`, `cancel`; replaces `wait` deferred/until/list and the `cancel` tool).
  Automations are one `automations` tool (`list`, `read`, `history`, `create`, `update`, `delete`,
  `run`). Update `product-docs/features/automations.md` and any wait/until docs that name the old
  forms; the native "Waiting" prompt section only got a one-line swap.

## Queued fixes (after the tool review)

Done 2026-11-28: New chat navigation; native `abort-bash` effect owner (folder/sandbox/credential
changes stop running Bash, then apply); subagents get `search_files`; Settings → Subagents; legacy
subagent stack removed; product-docs pass for the new tool names; Defuddle fallback when keyless Jina
refuses; desktop notification click opens its chat; plugin changes and `app reload` leave a note in
the asking chat; `search_tools` groups (`tool-groups.ts`, plugin tools use the plugin's name);
models can set a plugin's saved-key field to a Vault reference with approval. Unit tests updated
for the new tool names and save-now plugin toggles (all pass except the two historical-data suites,
which need their extracted v61 / old browser inputs); core E2E not rerun (it rebuilds core `dist`).

Still open:
- Optional: notify the parent once all its subagents finish; skills on a subagent type; a
  `com.promi.tools.groups` manifest field if a plugin wants groups other than its own name.
- Live checks: subagent escape attempt (needs a scripted provider), `message`/`stop`, temporary tool
  sharing, `threads read` of a subagent, `read skill://…`, desktop tool under `dev:electron`.
- Old `~/.promi/profile-research.md` files are left alone.

## Development loop gaps found while doing the above

- The dev watcher rebuilds `packages/core` but not `packages/runtime`, while the core loads
  `@promi/runtime` from its built `dist/`. Runtime source changes need
  `pnpm --filter @promi/runtime build` plus a core restart before dev sees them.

## Canvas and local drafts

- Decide whether open file tabs should close or retarget after a rename/delete. Never leave a tab
  silently pointing at a path that no longer represents the opened file.
- Move renderer-lifetime image and document draft stores behind an injectable repository and persist
  them in IndexedDB if they must survive refresh or renderer crashes.
- Add component tests proving that attachments, open tabs, and dirty file drafts restore only in the
  owning chat and are cleared after successful send/save/discard.
- Keep user-authored drafts non-evicting unless the UI explicitly warns and offers recovery. Bounded
  LRU storage is appropriate only for disposable navigation state such as canvas tab layout.

## Worktrees and development runtimes

- Derive an isolated profile, deterministic port, and runtime identity for every Git worktree in both
  desktop and browser development scripts.
- Add committed Worktrunk dependency setup that installs dependencies but never launches Promi.
- Add a `pnpm runtime:show` command that prints the derived identity, profile, ports, origin, process
  manager ownership, and manifest path.
- Prove with temporary worktrees that profiles, SQLite/WAL, credentials, sessions, plugins, caches,
  ports, manifests, and processes cannot overlap.
- Keep profiles after worktree removal unless the user explicitly deletes them.

## Onboarding and user-owned documents

- Preserve a hand-written frontmatter `notes:` value when rewriting `user-info.md`; do not silently
  drop it in favor of only the Markdown Notes section.
- Make legacy user-info migration transactional: sanitize first, move the legacy file safely, write
  the new file, and report success only when the old live source is gone.
- Reconcile prompt and schema policy for declined required names and nickname derivation. The model
  should not be told it can finish when verification cannot succeed.
- Merge or explicitly declare ownership for `profile-research.md`; current replacement semantics can
  overwrite hand edits.
- Remove broad `as unknown as ToolDefinition[]` casts from onboarding tool construction so schema
  drift is caught by TypeScript.

## Testing and verification gaps

- Add service-level lifecycle tests with a deferred runtime factory: concurrent open/open,
  open/background delivery, creation failure/retry, stale release after replacement, deletion during
  delivery, and shutdown with one failed disposal.
- Add renderer integration tests with React Testing Library or an equivalent harness for session
  switching, reconnect, navigation fencing, per-chat drafts, and background generation.
- Add boundary tests for core supervisor readiness parsing, Electron capability authentication and
  timeouts, unknown operations, oversized bodies, and external-navigation restrictions.
- Add client tests for every request timeout class, authentication mode, schema failure, and
  non-success response mapping.
- Keep probes and tests on scratch profiles; never use the real `~/.promi` profile.
