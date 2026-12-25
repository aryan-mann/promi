# Working in this repository

Promi is a standalone, plain-Node chat core with a local browser UI and an optional Electron client.
The core runs conversations on Pi durable (`@earendil-works/pi-durable`, pinned through
`@promi/runtime`) behind product-owned presentation capabilities and Chord remote contracts. The
renderer connects through `@promi/client` over an authenticated loopback WebSocket. The core entry is
`packages/core/src/core/lifecycle/serve.ts`, which calls `openNativeApplication` in
`packages/core/src/core/lifecycle/bootstrap.ts`.
Electron owns only the window, core supervision, and native tools.

The product is a desktop AI workspace, not a coding-agent IDE. Regular chats start in the shared
`~/.agents/workspace` and can also use directories the user explicitly trusts.

## Shared local checkout workflow

When Promi threads share this local checkout, work directly in its existing dirty `main` working
tree unless the user explicitly requests a branch or worktree. Do not silently isolate feature
work on another branch: a normal Rebuild captures this checkout, not those separate changes.
Inspect existing changes, coordinate overlapping file ownership, and preserve other threads' bytes,
unstaged hunks and index entries. Never reset, clean, stash or discard unrelated work to make an
integration easier. No implicit commit, push, dependency repair or app activation follows from
permission to edit source. Frozen plain-directory verification snapshots with isolated dependencies
are allowed when needed to avoid modifying the running launcher's bootstrap installation; they are
not alternate development branches.

When updating dependencies, use the repository's [update-dependencies skill](.agents/skills/update-dependencies/SKILL.md) to check each candidate for upstream replacements for local workarounds.

## Launching Promi for tests

**Isolated test launches do not require user approval.** You may build, launch and relaunch a
scratch copy to verify the feature you are working on. Use a disposable profile, separate shared
workspace and runtime registry, and independent loopback ports. Give Electron its own temporary
user-data directory and isolate OS preferences. Keep real accounts, credentials and login items out
of the test. Stop only the processes you started and clean up the scratch session afterward.

For a non-isolated launch, ask for an explicit, temporary invitation first. Starting another copy
can take over the single-instance lock, steal focus or interrupt the user’s work. Permission for a
live launch covers that moment only. Do not carry it forward to later steps or sessions.

## Verify without launching

See [isolated full verification](docs/development/verification-cli.md) for `pnpm verify --full` and exact-source checks.

Everything below is fair game and requires no window:

- For each edit, use the [three-minute development check](docs/development/verification.md): `pnpm test <changed files>` in a shared tree or `pnpm test` for all local changes. It includes typechecking for code. Do not run the full gate on each iteration.
- Before pushing to `main`, require completed, passing `pnpm test:full` and `pnpm typecheck` results for the exact commit being pushed, from a clean checkout or an isolated snapshot of that commit. A failed or incomplete run of either command blocks the push. This also applies when a push is explicitly requested. Never bypass the gate.
- Do **not** run `pnpm --filter @promi/desktop build` unless the user explicitly asks for a desktop build or the build is needed for an isolated test as described above. Typecheck and focused tests are the default verification path.
- `apps/desktop/probe-core.mjs` starts the real core under plain Node and connects with `ChatClient`,
  without opening a window. Build the core first, and always use a scratch profile:

  ```bash
  pnpm --filter @promi/core build
  PROMI_PROFILE_HOME=/tmp/prom-scratch node apps/desktop/probe-core.mjs
  ```

  The probe refuses any profile that is not under `/tmp`. Pass prompt arguments to talk to the
  Profile session, `--chat …` to create a normal chat, or `--reload` to exercise extension reload.

## Testing

For interactive browser exploration, use the [agent-browser skill](.agents/skills/agent-browser/SKILL.md). For a repeatable browser check, use the [scratch browser testing skill](.agents/skills/scratch-browser-testing/SKILL.md).

Tests must earn their maintenance cost by proving Promi behavior. Use focused unit tests for pure,
deterministic logic and core end-to-end tests for product workflows. A core E2E test starts the built
plain-Node core with a scratch `PROMI_PROFILE_HOME`, connects through the authenticated production
HTTP/WebSocket surface, and keeps the real `NativePromiService`, Pi durable runtime, plugins,
tools, persistence, and client in the path. The only acceptable deterministic substitute at that
boundary is a scripted model provider, which avoids network cost and nondeterminism while leaving
the application integration intact.

Do not call a collaborator-shaped object cast through `unknown`, a captured registration callback,
or a source-text assertion an integration test. Those can support a genuinely isolated unit, but
they do not prove that extensions load, tools execute, sessions persist, or transports compose.
Prefer a smaller number of named workflow tests over a large assertion count, and report those
workflows—not the aggregate number of passing tests—as feature evidence.

Do not add browser tests whose primary subject is browser behavior. Chromium is a mature dependency;
Promi does not need tests proving that it can render HTML, dispatch a click, retain an input value,
or perform native drag and drop. Browser-level tests are justified only when the behavior under test
belongs to Promi and cannot be established below that boundary, such as duplicate transcript identity
after reconnecting or opening a direct chat URL. Even then, assert the product invariant rather than
the browser mechanism.

## Keep runtime schemas and types aligned

Do not add compatibility shims that validate a surrogate value and then restore or substitute a
different runtime value. Do not cast around disagreements between TypeScript types, runtime schemas,
and actual dependency behavior. A value accepted by Promi must have one contract across static types,
wire validation, and runtime execution.

When an upstream dependency's types or exported schema do not describe behavior Promi needs, use a
documented supported representation. If none exists, fix the dependency boundary directly—upgrade,
contribute upstream, or maintain an explicit dependency patch that updates runtime behavior, exported
types, and schemas together with focused tests. Never hide the mismatch in Promi application code
with representative placeholder values, shadow types, `unknown` casts, or parse-then-rewrite logic.

## How the user runs it, and what reloads

The repository exposes the same three surfaces in development and production modes:

| Development | Production | Surface |
| --- | --- | --- |
| `pnpm dev` | `pnpm start` | Local browser |
| `pnpm dev:tailscale` | `pnpm start:tailscale` | Tailnet HTTPS browser |
| `pnpm dev:electron` | `pnpm start:electron` | Electron |

Development commands watch and rebuild the core and provide renderer HMR. `pnpm dev` opens its local
browser tab; `dev:tailscale` prints its Tailnet URL; Electron output goes to
`/tmp/prom-electron.log`. Electron development performs its first complete core build before
starting its watcher or app, avoiding partial `dist` output.

Production repository web commands run a stable application supervisor, use no source watchers,
and retain the production profile. The supervisor builds isolated A/B core+browser snapshots on
first adoption. Each new slot installs its captured lockfile with pnpm into private `node_modules`,
reusing pnpm's shared package store through clone-or-copy imports. Apply may download required
packages; it does not fetch Git source, select unlocked versions, or change the checkout installation.
Package trees are not recursively hashed. Existing checkout-linked slots remain dependent on the
checkout until replaced. The supervisor still uses checkout bootstrap packages, so stop it before
installing there. While it runs, prepare dependency changes with manifest edits and
`pnpm install --lockfile-only --ignore-scripts`, then use Apply to install inside standby.
Settings distinguishes Restart (current build) from Rebuild (local source and locked dependencies).
The supervisor drains admitted work and awaits actual process exit before replacement. During drain a
person (never the model) may choose **Stop work now**: it skips the wait and ends its own child after a
15-second grace if shutdown hangs. Only two
slots are retained; the next rebuild consumes the older rollback slot. Supervisor and toolchain
changes need manual adoption, and binary rollback is conservatively restricted to compatible builds,
never data restoration. The independent `/__supervisor` recovery page and `/__supervisor/api/*`
endpoints are served by the stable host before application-slot validation or startup; they support
recovery after a stopped core or failed first install/build while retaining ownership and migration fences.
See `docs/development/supervisor.md`. Electron and compiled distributions retain their existing
launch behavior and do not offer these controls.
`pnpm start:fresh` and `pnpm start:tailscale:fresh` load the latest supervisor and explicitly install
locked application dependencies in standby, build, and start while preserving profile data. They
require the old launcher to be stopped and never bypass live ownership. Fresh startup replaces saved
build references without fingerprint validation and explicitly retries from local source after a
previous startup fence; chats and settings are preserved.
`verifyDepsBeforeRun: false` keeps pnpm from implicitly installing into the checkout before scripts.
Normal production start reuses the current compiled slot without installation.
The local and Tailnet web servers print their URLs without opening a browser.
`start:tailscale` uses port `1337` by default, while `dev:tailscale` uses `56667`; set
`PROMI_TAILSCALE_PORT` to override either default.

For self-development, run both commands from the same checkout: use `start:tailscale` as the stable
control conversation and `dev:tailscale` as the watched target. Every repository development mode
(`dev`, `dev:tailscale`, and `dev:electron`) defaults to the isolated `~/.promi-dev` profile and
`~/.agents-dev` workspace/artifact root; production launchers keep `~/.promi` and `~/.agents`.
Managed launchers from both profiles publish a deterministic latest-state
manifest under the shared `~/.promi/runtime/instances/` registry and pass its path through
`PROMI_RUNTIME_MANIFEST`; see `docs/development/runtime-registry.md`. Local versus Tailscale exposure is not
part of instance identity, so only one live process may own each repository/mode/surface slot.

Local source production browser launches also support Settings → App → Remote access through Tailscale Serve, with an independent owner-gated loopback ingress to the same supervised core. Sharing changes do not restart the core; host adoption itself still requires a separately authorized manual relaunch. Mandatory password login and allowed Tailscale email filtering apply. No Funnel, global Serve reset or automatic tailnet-policy setup is permitted. See `docs/development/tailscale-serve.md`; other launch modes report unsupported. This does not replace the direct-certificate commands below.

Both Tailscale commands obtain an ephemeral certificate from `tailscale cert` and do not use Tailscale Serve.
Requests must originate from a Tailnet address and resolve through `tailscale whois`. The launcher
compares the peer's Tailscale account ID to its own node's owner ID from `tailscale status`; only
that same account is admitted. If the local owner cannot be determined, the Tailnet listener
refuses to start. There is no user allowlist or environment override that can widen access.
Tailscale ACLs remain an additional network boundary; owner-only access applies to every device
signed into the owning account, not just the launch machine.

Every browser launch (local, Tailnet, development, repository production, and packaged `promi start`
or `start:bg`) requires a profile-wide login password, because the browser host releases the core
bearer after login and sandboxed commands can reach loopback. When no verifier exists, a terminal
launch prompts for a password (at least 4 characters, at most 1024 UTF-8 bytes) with hidden input;
an unattended launch without a verifier refuses to start. `PROMI_PASSWORD` remains an alternative
for first setup or rotation. `PROMI_NO_PASS=1` is an explicit, warned opt-out that disables the gate
for that launch (and a `start:bg` service) without touching a saved verifier. Electron launches do not require a password, but honor an existing
verifier. At first setup or rotation, the launcher
writes only a salted scrypt verifier to a mode-0600 private file under the resolved profile root;
subsequent unattended starts, including `promi start:bg`, read the verifier without the original
password. A supplied different password rotates it. An absent environment variable does **not**
disable an existing verifier; removing the verifier while Promi is stopped makes the next browser
launch prompt for a new one. Browser login checks same-origin POSTs, rate-limits guesses, and returns a random opaque
HttpOnly, SameSite=Lax session cookie (Secure on Tailnet HTTPS, preserving OAuth redirects); the app's token and core proxy
are inaccessible without that session. The cookie is a browser-session cookie and its server-side
session expires after 24 hours or on launcher restart. Electron retains a session in main-process
memory, never the renderer; it lasts until Electron quits. The verifier never enters the renderer;
the password is transiently submitted by the login form and is not sent to the core process.
Environment secrets can appear in shell history if typed
literally; use a private prompt or process-manager secret facility instead. Local loopback core
bearer access remains a host-machine boundary, not a substitute for OS account isolation.
`TAILSCALE_BIN` can point at a CLI binary that is not on `PATH`, and the standard macOS app location
is detected automatically. Certificate and private-key files live only in a mode-restricted
temporary directory while loading and are deleted before the server starts. Stopping either command
stops its server and core together. Neither command opens a browser.

`pnpm run package` produces a platform-specific compiled web distribution under `dist/package/`.
The archive contains the built core and renderer plus a small `promi` CLI; it does not contain the
repository source tree, Electron, pnpm, or a compiler. `promi start` serves the compiled app
locally and `promi start --tailscale` uses the same Tailnet HTTPS exposure as `start:tailscale`. In a
terminal, `promi start`/`start:bg` ask about anything their flags (`--tailscale`/`--local`, `--port`,
`--new-password`, `--yes`) leave open, defaulting to Tailscale when it is running
(`apps/desktop/scripts/start-options.mjs`); without a terminal they ask nothing and stay local unless
`--tailscale` is given. `promi start:bg`
installs the same process as a per-user launchd service on macOS or systemd user service on Linux;
`promi stop`, `promi logs`, and `promi status` operate that lifecycle. Each service start runs the
account's login shell once (`apps/desktop/scripts/shell-environment.mjs`, `-l -i -c`, 30 s default via
`PROMI_SHELL_ENV_TIMEOUT`, `0` skips) and layers the service manager's variables on top; on timeout
or failure it starts with the minimal environment and logs only the reason, never values. The outcome
is recorded for `promi status`. On Linux, `start:bg` enables systemd lingering. The public installer only
installs the bundle and never starts it. Although the package script is named `package`, invoke it
as `pnpm run package` because `pnpm package` is a pnpm built-in command.
`pnpm package:test` performs that build, verifies and extracts the native archive, starts it against
a fresh temporary profile, and removes the extracted bundle and profile when the foreground process
exits. It never opens a browser itself.

The HTTPS browser surface is installable as a PWA. Its service worker owns installation lifecycle
and local completion notifications but deliberately does not cache authenticated app responses or
development bundles: Promi still needs a live core connection. Notification permission and the
per-device opt-in live under Settings → App → Notifications. A backgrounded page can notify when the revisioned
chat-state resource reports a completed response; a fully suspended or closed PWA needs a future push
service to wake up. Browser app names and generated icon hues are saved per origin by the host;
see `docs/development/pwa-identity.md` for stable manifest serving, settings and launcher adoption.

`pnpm dev:reset` idempotently deletes `~/.promi-dev` and starts nothing; `pnpm dev:reset --workspace`
also deletes `~/.agents-dev`. It refuses while a live core holds that profile's `core.lock`, and it
never touches production data. Never run this unless the user asks.

What that means for a change you make:

| Changed | Applies when |
| --- | --- |
| Core service, session store, listener, runtime | Core restarts and the renderer reconnects |
| Renderer or main process | Only after the user relaunches (or immediately under `dev`, `dev:tailscale`, or `dev:electron`) |

Core source changes, including the Main Chat prompt, restart the supervised plain-Node process.
Plugin changes apply through the publication boundary without a restart.

The visible "Hi Promi!" opening message lives in `packages/core/src/core/chats/service/notifications.ts`.
Editing it needs a core restart, and it is only sent to a Main Chat that has no messages yet.

## Architecture

Three processes, one of which is optional:

```
Electron main  ──spawns──►  Node core (packages/core/dist/serve.mjs)
       │                         │
       │  IPC: core connection   │  Pi protocol over ws://127.0.0.1:<port>/pi
       │  (url + bearer token)   │  HTTP: /health, /app/state/:section,
       ▼                         │        /app/reload, /app/sessions/:id
                                 │  Socket.IO: /app/socket.io (invalidations only)
  sandboxed renderer  ───────────┘
  ChatClient + ChatSession (Chord)
```

- **Core** is transport-neutral. `NativePromiService` owns chat runtime acquisition; `createChatServerHost()` exposes it through Pi's `ServerHost`. Unix sockets,
  WebSockets, tests, and a future remote listener all acquire the same runtime objects. It has no
  Electron import.
- **Electron main** supervises the core, creates the window, and hosts a tiny allowlisted HTTP
  callback for desktop-only tools. It has no Pi dependency.
- **Renderer** is a view. Pi owns routing and Chord owns immutable live state replication.
  `ChatSession` validates the projection; React only subscribes and renders. Chat operations do not go through Electron IPC.

The core prints one JSON readiness envelope on stdout (`type: "promi-core-ready"`) and
nothing else. Diagnostics go to stderr so the bearer token is never copied into ordinary logs.
The owning Electron or browser supervisor consumes that envelope; never copy it into lifecycle logs.
If the launching process dies without stopping it (for example `kill -9`), the core notices it was
reparented within about a second and shuts down normally, releasing `core.lock`; detached Bash
workers abort their running command when the core's IPC channel closes.

### Core HTTP / WebSocket surface

Bound to `127.0.0.1` with an ephemeral port. Every request needs `?token=` or
`Authorization: Bearer`.

| Path | Role |
| --- | --- |
| `ws://…/pi` | Binary Pi protocol frames only |
| `GET /health` | Liveness |
| `GET /app/performance` | Bounded, authenticated local duration summaries and opt-in detailed traces; no payloads |
| `GET /app/state/:section` | One authoritative revisioned resource: `bootstrap`, `chats`, `settings`, `models`, `activity`, or `automations` |
| `ws://…/app/socket.io` | WebSocket-only Socket.IO revision invalidations plus periodic current revision maps; no state snapshots or replay |
| `PATCH /app/config` | Update validated product and sandbox settings |
| `GET/PATCH /app/user-info` | Read or revision-safely replace the user-owned personalization file |
| `PATCH /app/skills/:id` | Set a non-core skill's `disabled` frontmatter through Skills settings |
| `POST /app/connections/:server/oauth` | Start, complete, or cancel OAuth sign-in for an approved HTTP service |
| `POST/DELETE /app/models/providers/:id/oauth` | Submit a pasted provider callback/code or cancel a pending account sign-in |
| `POST /app/models/providers/:id/selection` | Choose an available model, explicitly enable it, persist it as the default model, and start a fresh open Main Chat |
| `POST /app/reload` | Reload `config.json`, credential discovery, and every active session's extensions |
| `POST /app/settings-files/:file/reset` | Set an unreadable `config.json` or `trusted-directories.json` aside as `<name>.corrupt-<time>` and restore defaults |
| `POST /app/automations` | Create a manual or scheduled automation |
| `PATCH/DELETE /app/automations/:id` | Update or delete an automation definition |
| `POST /app/automations/:id/run` | Start a manual run in a new independent chat |
| `POST /app/interactions/:id/respond` | Resolve or cancel a pending typed renderer interaction |
| `POST /app/folders/browse` | Folder names inside one folder (home by default) for the renderer folder picker; names only, grants nothing |
| `POST/DELETE /app/trusted-directories` | Add or remove an additional trusted filesystem root |
| `POST /app/sessions/:id/trusted-directories` | Add or remove trusted roots for one chat |
| `GET /app/sessions/:id/commands` | List slash commands, prompt templates, and skills for an active session |
| `POST /app/sessions/:id/commands/completions` | Resolve an extension command's argument completions for the current draft prefix |
| `GET /app/sessions/:id/details` | Read bounded current chat metadata plus title/description history without hydrating plugins |
| `GET /app/sessions/:id/trajectory` | Read a bounded current trajectory directly from durable storage without hydrating plugins |
| `GET /app/sessions/:id/history` | Page saved transcript items with continuation across response size limits |
| `GET /app/sessions/:id/history/:messageId/images/:index` | Load one saved raster attachment from the selected chat branch |
| `GET /app/sessions/:id/compactions/:markerId` | Read the exact summary represented by a Compacted timeline marker |
| `POST /app/sessions/:id/images` | Authenticated raster-image preview from a local path named in chat Markdown |
| `POST /app/sessions/:id/temporary` | Hide a newly created chat from product discovery while preserving direct-link access |
| `POST /app/sessions/:id/messages` | Accept a validated user message with attachments into the durable queue; submit when idle |
| `POST /app/sessions/:id/files/list` | Lazily list the `~/.agents` canvas root or one of its trusted directories |
| `POST /app/sessions/:id/files/read` | Read a bounded text-file preview for a canvas tab |
| `POST /app/sessions/:id/files/download` | Stream one trusted file as a browser download |
| `POST /app/sessions/:id/plugin-pages/tools` | Run tools for a page approved for `tools.call`, in order, through the nested-call pipeline |
| `POST /app/sessions/:id/html-previews` | Mint a short-lived, single-use capability for one bounded HTML document |
| `GET /app/sessions/:id/html-previews/:capability` | Render capability-scoped HTML with an isolated script policy and no app bearer |
| `POST /app/sessions/:id/files/rename` | Rename a writable canvas item within its current directory |
| `POST /app/sessions/:id/files/delete` | Permanently delete a writable canvas item after renderer confirmation |
| `POST /app/sessions/:id/files/write` | Save a bounded UTF-8 text file after write-policy and revision checks |
| `POST /app/sessions/:id/review-diff` | Read a bounded local Git comparison for a human-selected repository or worktree |
| `POST /app/sessions/:id/review-comments[/list]` | Create or list locally persisted line-review comments |
| `PATCH/DELETE /app/sessions/:id/review-comments/:commentId` | Update, resolve, or remove a local review comment |
| `POST /app/sessions/:id/review-comments/status` | Change delivery state for a bounded comment batch |
| `POST /app/sessions/:id/queue/send` | Interrupt once and submit selected queued messages in queue order |
| `PATCH /app/sessions/:id/queue/:messageId` | Compare-and-set text of a still-queued ordinary message, preserving order and attachments |
| `DELETE /app/sessions/:id/queue/:messageId` | Remove a pending message that is not already being sent |
| `POST /app/sessions/:id/interrupt` | Queue a user message and cancel interruptible work in the active turn |
| `POST /app/sessions/:id/viewed` | Clear attention after the selected conversation is visibly rendered |
| `POST /app/sessions/:id/unread` | Restore attention when the user marks a conversation unread |
| `POST /app/sessions/:id/rewind` | Move the conversation branch before a user message and return its text for editing |
| `POST /app/sessions/:id/replay` | Move before a user message, switch models, and regenerate that response |
| `POST /app/sessions/import/pi` | Copy every not-yet-imported normal Pi CLI session into Promi-owned chat storage |
| `POST /app/sessions/:id/resources/remove` | Remove one link (by `uri`) from a chat's links list; an unknown `uri` is a no-op |
| `PATCH /app/sessions/:id` | Rename, pin, archive, or restore a chat |
| `DELETE /app/sessions/:id` | Delete a chat (not the Profile session) |

Product metadata comes from the authoritative `chats` HTTP resource, with Socket.IO revision
invalidations and periodic revision maps. The renderer does not maintain a second protocol session
list. `Presentation` exposes creation and attachment through Chord; `Chat` exposes bounded state and
commands. Each authenticated connection has one presentation-scoped attachment, and multiple connections may
observe the same runtime. Disposing an old view never detaches its replacement. Runtime closure
retires affected product attachments and stops their state feeds.

On a dropped protocol connection, the renderer re-reads the core connection with backoff and creates
a fresh `ChatClient` and `ChatSession`. It never replays mutations automatically. The readiness
envelope includes the expected `serverId`, which the client checks against the product presentation state before becoming usable.

`@promi/client` is the renderer/browser wrapper around that surface. In Electron the
connection comes from preload IPC; in browser development Vite serves it at `/__promi/connection`.
Browser hosts release the connection only after password login; the browser
host also guards `/app`, `/pi`, `/health`, `/callback`, and `/debug`, including core WebSocket upgrades.
The browser login route is `POST /__promi/login` and is deliberately separate from the core bearer.

The `activity` state resource carries aggregate context usage, compaction markers, and short-lived
cache-miss notices for active sessions. Context totals come from the runtime's context usage; Pi
does not expose the per-category prompt breakdown shown by some hosts, so the renderer must not
invent one. The renderer interleaves derived compaction markers by timestamp without mutating Pi's
transcript. Selecting a Compacted marker lazily fetches and displays the exact summary that replaced
the older model context; summaries stay out of state-resource delivery. After compaction the live
snapshot only contains the kept window; earlier turns stay on the session tree and are loaded
through `GET /app/sessions/:id/history` when the user scrolls
up. Cache-miss notices expire after ten seconds and are presentation state, never
transcript entries.

### Interactive UI

See [runtime apps](docs/development/runtime-apps.md) for `promi_ui` and Canvas, [renderer guidance](docs/development/renderer.md) for generated message context, [Vault](docs/development/credential-vault.md) for scoped MCP OAuth, and [computer providers](docs/development/computer-providers.md) for supervised computer use.

`InteractionBroker` is the shared wait/resume mechanism for UI that belongs in the renderer. A
caller opens a Zod-defined request carrying `kind`, `sessionId`, and presentation data; the broker
publishes it in the `activity` resource's interactions and parks the caller. The renderer maps `kind` to a
compiled React component, posts a typed result to the endpoint above, and the broker resolves the
original promise. The domain caller revalidates the result and owns all side effects.

Callers include product tools (`ask_questions`, every confirmation from `settings`,
`automations`, `notify` and `plugins`), native code consent, Vault forms, and slash commands
(`select` in a native plugin command). Terminal-only UI is never remotely renderable. Host command names, availability and completion choices live in
`packages/core/src/core/chats/host-commands.ts`; prompt templates load from the
profile's `agent/prompts/`, then `~/.agents/prompts/`, then the bundled `packages/core/prompts/`,
and an `interrupt: true` template steers an active run instead of queueing.

Never let the renderer submit arbitrary tool-result text or side effects. It returns only the
schema-validated choice. React functions cannot cross the process boundary; built-in interaction
kinds must have a view registered in `components/Interaction.tsx`. Terminal-only `ctx.ui.custom`
components are not remotely renderable, and component-factory widgets are rejected while string-line
widgets remain portable.

The composer gets its slash-command catalogue from the core: host commands, native plugin commands
(`packages/core/src/core/system/plugins/commands.ts`), skills and prompt templates. Argument completions are resolved lazily
through the authenticated app endpoint. Selecting a command or argument only inserts plain text;
submitting still goes through ordinary message admission.

`InterruptibleOperationBroker` is separate from `InteractionBroker`: it tracks long-running tool
work that will finish on its own but can be cut short by a new user message. It publishes generic
operation presentation state through the revisioned `activity` resource and gives the tool a scoped
abort signal. The
interrupt endpoint queues the message as steering before cancelling the operation, so the
model receives both the tool's ordinary cancellation result and the user's new message. Explicitly
stopping the turn still uses the ordinary session abort.

`wait` waits for bounded real time (`seconds`) or for running subagents (`subagents`); a user message
steered into the running turn interrupts it (a queued one does not), and waiting never consumes subagent results (`subagents` `result` does). `schedule`
brings the chat back later: `after`/`at` deliver a reminder, `until` runs a bounded code check
every `every_seconds` (at least 300) up to `max_checks` and wakes the chat on a match, exhaustion
or repeated errors; `list` and `cancel` manage them. The judge or a person approves the exact until code before scheduling. Checks run without a model
or dialogs, with read-only tools and literal observation-only Bash. Results are untrusted progress
from 0 to 1, with a short optional note. A result of 1 means the condition is met. Pending returns appear in
the activity resource and the renderer counts down the next one above the composer. Each
occurrence is accepted durably once; that is not a promise that an external side effect runs
exactly once across a crash.

### Message queue and inline activity

On desktop, sending while a response runs steers it (`POST /app/sessions/:id/interrupt`); hovering
send offers Queue (or Alt+Enter), which holds the message until the response settles. Mobile queues.
Pending messages are durable in Pi durable's store and appear as presentation rows in the chat
snapshot; one drains after each safe response settlement. Each row can force-send or remove a message; more than three rows also offers Send all,
which interrupts once and combines that batch into one user turn without discarding attachments.
Recovery requires explicit retry rather than silently replaying uncertain delivery. See [`docs/message-queue.md`](docs/message-queue.md).

`ask_questions` offers question forms to the model; inline layouts, reply forms, local HTML pages
(`<promi:html file>`) and images (`<promi:image>`, `<promi:images>`) use response-native XML UI. Media
paths are absolute local files that core trust-checks when the renderer loads them. `<promi:html>`
loads through the HTML preview route, not `srcdoc`, because a `srcdoc` frame inherits the app's
`script-src 'self'` and its inline scripts never run; full screen portals the frame out of the
transcript's CSS containment and requests a fresh one-shot preview URL. Chat images (Markdown and
`<promi:image>`) render through `LightboxImage`, which opens `ImageLightbox.tsx`: a detached React root
that collects the transcript's loaded `img[data-lightbox-image]` in DOM order. Older
transcripts with inline HTML calls still render. Question and historical HTML output start expanded
with a collapse toggle that preserves mounted form/iframe state. Working labels
display elapsed seconds or minutes, updating in the leaf rather than rerendering the transcript on a timer.

### Conversations and tools

Two kinds of chat, indexed in `~/.promi/promi.sqlite`: the permanent Main Chat (internal kind
`profile`, shown as **Promi**, never deleted) and ordinary `chat` conversations, which start in the
shared agents workspace. Conversation history and pending work live in Pi durable's store,
`conversations.v1.sqlite` in the profile; `NativePromiService` owns chat
lifecycle, organization, notifications and the opening "Hi Promi!" message, sent once to a Main Chat
with no messages when a usable model exists.

Product tools are native registrations in `packages/core/src/core/system/product-tools/tools.ts`,
with their side effects owned by the bindings and configuration modules in the same directory:
`threads`, `this_thread`, `notify`, `ask_questions`, `present`, `settings`, `automations`,
`classify` and `plugins`. Scheduling (`wait`, `schedule`), `subagents`, `app`, `desktop` and file
tools come from their own native modules; optional plugins add more, including Todo board and web search. Every model-requested change that matters (settings, automations, chat creation
outside the caller's own scope, plugin code) is confirmed by the user; unattended checks and
automation runs are refused anything interactive.

Tool discovery keeps the provider's tool list fixed: models see `search_tools`, `read_tools`,
`call_tools`, the habitual file tools, and codemode, and reach every other permitted tool through
them. Search results carry a `group` (`tool-groups.ts`; a plugin's tools take its name).
Prompt tiers come from the live registry: Direct tools appear in full, Pinned by name, Other only
through search. Plugins declare tiers with `com.promi` `tools.direct` / `tools.pinned`.

A plugin or settings change is applied by the publication boundary: it waits for admitted work,
including the caller's own turn, so tools never await it. They return immediately and the outcome
is posted to the asking chat as a host note (`NativePromiService.hostNote`).

The resolved shared workspace, artifacts directory, and exact profile `state/` subtree are always
trusted read-write roots and cannot be removed (`~/.agents` in production and `~/.agents-dev` in
repository development). The system temporary directory (`os.tmpdir()`, usually `/tmp`) is also a
permanent read-write root unless the profile itself lives beneath it, so tools that need scratch
space work; it is shared with every other application running as the user. The state grant never extends to the parent profile root; it is reserved for
non-secret structured data deliberately shared with assistants. Profile skills and the resolved
runtime registry are always readable but never made writable by those product grants, so a skill can
load its references and the current launcher-owned runtime manifest.
Global roots live in
`trusted-directories.json` and are managed from Settings; per-chat roots live in that chat's
SQLite metadata and are managed from its context menu, `/chat trust`, or the `chat.trusted_directories` setting (user-approved). Added
roots carry a `read` or `read-write` grant; existing string-only grants migrate to `read-write`, and
the built-in read-write roots remain permanent. Machine-level Promi discovery (`~/.well-known/promi`, a plugin root) is a
default implicit read-only root so organization-managed plugin skills and their references can be
read; an explicit user grant on that path, including read-write, still applies, and a root that
would contain the profile (as with a scratch `PROMI_PROFILE_HOME`) is never granted. Existing absolute directories from the
core's launch-time `PATH` are additional implicit read-only tooling roots. Known user-local layouts
promote a bin path to the smallest useful toolchain capsule (`~/.local`, Cargo plus Rustup, Bun,
Pyenv, or one active NVM version), because executable wrappers and symlinks often load adjacent
runtime files. These roots are omitted from editable Settings state and user-facing file-root
discovery but reported by the `trusted_directories` tool.
Filesystem tools canonicalize existing paths before access, so `..` and symlinks cannot escape the
effective union. The core-owned `read`, `write`, and `edit` tools may request a user-confirmed,
one-call exception for an exact file operation outside the union after an initial denial. `write`
may replace a regular file or create one under an existing parent and includes bounded complete
content in the confirmation. This does not change directory trust or extend to Bash, other file
tools, canvas, or subagents. See
[`docs/development/filesystem-approvals.md`](docs/development/filesystem-approvals.md).
Missing `config.json` starts with sandbox protection on and `passGithubToken` off. Existing
explicit settings are preserved; partial, legacy, or unreadable configuration keeps the protected
default. Unsupported platforms or setup failures refuse commands, never fall back to unprotected
execution. Matching judge rules require human confirmation when neither the selected classifier nor the selected chat-model fallback can decide;
unattended calls needing confirmation are denied. When sandbox protection is enabled, Bash uses
`@anthropic-ai/sandbox-runtime`: reads are allowlisted to every current grant while writes are
allowlisted only to `read-write` roots. Reads from the user's home are denied except inside those
roots, sensitive environment variables are removed, and `PROMI_ARTIFACTS_DIR` supplies the
real artifact path because sandboxed Bash has a synthetic `HOME`. Sandboxed TCP networking follows
the host, including public, loopback, private, and Tailscale destinations; Unix sockets and Apple Events
remain blocked. When sandbox protection is disabled, Bash instead inherits the host home directory
and complete environment, including credentials, and has the user's ordinary filesystem and network
access; `PROMI_ARTIFACTS_DIR` remains available. Bash commands run through one-shot worker processes so
each invocation owns its process-global sandbox manager; the core fairly schedules at most sixteen
workers across chats and two active commands per chat, with additional commands queued in session order. On macOS, the narrow `trustd` allowance required by Go
TLS clients stays enabled so commands such as `gh` can verify HTTPS certificates through the network
proxy. Never fall back to unsandboxed Bash when sandbox setup fails.

Local raster-image previews are a presentation capability rather than a model filesystem grant.
An authenticated renderer may display PNG, JPEG, GIF, WebP, or AVIF files named in chat Markdown,
including files outside trusted directories, subject to file-type and size validation. The model's
read, write, and Bash tools remain constrained by the ordinary global and per-chat trust policy.

The right-side canvas is a resizable, collapsible tab workspace for regular chats. On desktop it and
the left Chats sidebar take turns (`createSidebarGroup` in `Sidebar.tsx`): opening either one, by
button, drag, or a tool opening a canvas tab, collapses the other; if both start open, the canvas
collapses to its rail. Todo and Workspace
open as its initial tabs, with Todo bound to `~/.agents/workspace/tasks/todo.md`. Project chats additionally place a Project overview tab before them; selecting the project sidebar item opens the coordinator conversation and selects that tab when it is open, while only worker threads appear beneath the item. These default tabs (registry `defaultTab`) close like any other tab and come back from the plus picker. A tab's context menu can also pin it (registry `pinnable` kinds: files, folders, reviews, plugin panels) to every chat. Which defaults are closed, the pinned tabs and their order are one per-device layout for every chat (`promi-canvas-tab-layout` in local storage, `canvas/canvas-tab-layout.ts`). Every tab can be dragged, moved with Alt+Shift+Arrow or moved from its context menu; other tabs stay per chat for the page's lifetime, after the device tab they followed. Its tab-type picker
is generated from launchable registry entries plus the closed default tabs. The first-party Review POC opens any human-selected
local Git repository or worktree without treating the presentation path as a model filesystem grant,
selects a PR-style branch comparison, unstaged changes, or the last commit, and sends selected local
discussions as one ordinary user message. New branch-scoped threads and user/assistant replies live in
the dedicated model-visible `state/reviews.sqlite`, never the primary product database. Each send
creates a fresh `review_sets` ID with ordered thread mappings before enqueueing a standalone
`<review-set>` reference; it creates no Markdown artifact and grants no repository access. The XML
renderer shows a purpose-built review card while the model uses the same set ID to query only that
send. The renderer polls while Review is mounted so direct assistant writes appear without a second
push protocol, and outdated or orphaned anchors remain visible. Local review state never publishes
to GitHub without a separate explicit action.
Files treats `~/.agents` as an invisible virtual root
and directly shows only trusted children beneath it. Selecting a text file opens or reuses a
path-keyed file tab. Canvas directory and file requests use the same live global plus per-chat trust
policy as model filesystem tools; symlink escapes are filtered, binary files are rejected, directory
responses are capped at 500 entries, and file previews are capped at 20 MB
(`MAX_CANVAS_FILE_PREVIEW_BYTES`). A text file over that arrives cut and marked `truncated`; HTML and
SVG previews then show its size and the limit instead of rendering a partial page. Every file tab can download
its source through the same trust policy without the preview size limit. File-tree rename and
confirmed delete operations require write access and cannot mutate top-level product roots. Renderer canvas kinds are
registered with a Zod details schema and a component whose `details` prop is inferred from that
schema, leaving a validated registry boundary for future model-driven canvas requests.
Presented items (`present` and MCP Apps) live in core memory in the `activity` resource until
the chat runtime is disposed, so the renderer must not treat that list as tabs to restore. Each item
opens a tab once: core records the first `openedAt` through
`POST /app/sessions/:id/canvas-presentations/:presentationId/opened`, and the page-lifetime
`canvas/presentation-delivery.ts` opens an item that existed before the page loaded only when it
has no `openedAt`, while items arriving during the page always open. A closed tab therefore stays
closed across route remounts, reloads, and second windows.
HTML and HTM file tabs render a sandboxed iframe by default; Markdown renders through the chat
Markdown components. Both offer a source-view toggle. Writable UTF-8 text files up to 1 MB
(`MAX_CANVAS_FILE_EDIT_BYTES`, reported as `editable`) are editable in source mode; larger ones open
read only. Saves are revision-checked so an external change is never silently
overwritten; drafts survive switching canvas tabs. HTML preview documents use short-lived,
single-use capability URLs rather than the app bearer. Their opaque-origin iframe allows inline
scripts and styles plus embedded `data:` images, fonts, and media, while response CSP and Permissions
Policy deny external dependencies, connections, workers, child frames, forms, app-origin access,
and browser device capabilities. The renderer's own `script-src 'self'` policy remains unchanged.

Plugin canvas pages separately request bounded script, bound-file read/save, download, and `tools.call`
capabilities. `tools.call` pages get a core-inserted `window.tools.call()` that runs the chat's tools
(optionally limited by the contribution's `tools` list) through Pi's nested-call pipeline, so tool
policies and hooks still apply.
The host-owned approval UI can allow once, remember exact source/content/request, or deny; Settings
revokes remembered grants. Private approvals live at `AppPaths.pluginPageApprovalsFile`, never in
model-visible `state/`. Frames use isolated single-use document response URLs, not `srcDoc` (which
inherits the app's no-inline-script CSP). Core checks session-bound bridge tokens, current source
fingerprints and fixed file binding on every operation. Parent CSP, opaque-origin sandbox, filesystem
trust and revision checks remain unchanged; Node extension activation remains a separate trust grant.
See `docs/development/plugin-surfaces.md` and `packages/core/product-docs/plugins/pages.md`.

`config.json` stores one versioned document of independently registered document-backed config
resources, never secrets. Resources under `packages/core/src/core/config/entries/` own search metadata, reads,
mutations, confirmation, and effects. Document definitions additionally own their stored schema and
safe default. Delegated definitions for personalization, skills, security, and global trusted
directories retain their existing `user-info.md`, frontmatter, SQLite, and trusted-root stores as
authoritative; they are not copied into `config.json`. `core.personalization` is registered only for
Main Chat. `core.compaction` chooses
an optional enabled model and effort for compaction summaries (empty means each chat's own model);
it falls back to the chat's own model on any failure. Settings presentation sections are separate. The `settings` tool searches, describes or reads one definition,
and validates one named mutation that always requires the user's confirmation when the model asks. See [`docs/configuration-registry.md`](docs/configuration-registry.md).
When `core.sandbox` enables GitHub authentication, the core uses `GH_TOKEN` when present or imports the token
from the host's authenticated `gh auth token` command. The real value stays in the trusted one-shot
worker while Sandbox Runtime places a per-invocation sentinel in the sandboxed command environment
and substitutes the real value only for TLS-terminated HTTPS requests to `api.github.com` or
`github.com`. Git-over-HTTPS receives a separately masked, GitHub-scoped Basic authorization
header derived inside the trusted worker; Git-over-SSH remains unsupported. The real token is never
written to `config.json`, sent to the renderer, or placed in the sandbox child environment. `core.credential_routes` can additionally reference a host environment
variable and inject it as Bearer, Basic, or a validated named header for one exact TLS host and
optional path prefix. The value travels to the trusted worker only through its private inherited
pipe; it is never stored, returned, or added to the command environment. Changing these settings
aborts a running Bash command so a command cannot straddle two credential policies. `/reload` re-reads config and credentials without restarting the app; reapplying an enabled
credential setting also refreshes that credential.

## Packages

pnpm workspace. Node `>=22.19`. TypeScript is strict (`noUncheckedIndexedAccess`,
`verbatimModuleSyntax`). Tests are Vitest at the repo root.

| Package | Role |
| --- | --- |
| `@promi/core` | Host lifecycle and contracts under `packages/core/src/core/`, product implementations under `packages/core/src/features/`, and offline maintenance under `packages/core/src/scripts/`. Vite-built to `dist/*.mjs`. |
| `@promi/runtime` | The pinned Pi durable cohort and Promi's runtime layer: queue, schedules, tool gateway, history, MCP, and the native plugin SDK (`@promi/runtime/plugins`) |
| `@promi/desktop` | Electron main, preload, React renderer, dev scripts, `probe-core.mjs` |
| `@promi/config` | Product identity and every filesystem path. No I/O. |
| `@promi/protocol` | Zod schemas that cross a process boundary; core contracts are grouped by domain in `packages/protocol/src/core/` and re-exported by `packages/protocol/src/core.ts`. |
| `@promi/client` | Pi WebSocket transport, sectioned app-state HTTP, Socket.IO invalidations, and product requests |
| `@promi/cli-runtime` | The packaged `promi` CLI and its release checks |

Workspace packages that are TypeScript sources with no build step are bundled into Electron
targets. Do not externalize them. Never bundle the `electron` npm package: it is an installer
shim, and bundling it makes startup fail with "failed to install correctly".

## Profile isolation

The profile lives in `~/.promi`, never in the user's `~/.pi/agent`. Pi derives sessions,
extensions, `settings.json`, `models.json`, `auth.json`, and `AGENTS.md` from a single `agentDir`;
pointing that inside the profile root redirects private Pi state. Skills are isolated from Pi's private agent directory and project roots. Promi loads enabled
profile skills whose canonical files stay beneath `~/.promi/skills`, shared user skills discovered
through `~/.agents/skills`, and skills declared by enabled Promi packages. A shared skill may be a
symlink when its canonical files remain beneath the broader `~/.agents` root. Name precedence is
profile, then shared, then package. Shared and package skills are externally managed and are not
independently writable or toggleable through Promi's profile settings. Provider caches
go to `cache/providers` via `PROMI_PROVIDER_CACHE_DIR`.

Paths come from `createAppPaths()` in `@promi/config`. Do not join profile paths by hand.
`PROMI_PROFILE_HOME` (absolute) replaces the whole profile root, which is how tests and
`probe-core` stay off the real home directory. `PROMI_PROFILE_DIRNAME` only changes the
directory name under home. In a normal production profile, `workspaceDir` is the deliberate
exception to the profile root: it resolves to `~/.agents/workspace`. Repository development
launchers set `PROMI_SHARED_AGENTS_DIR=~/.agents-dev`; `PROMI_RUNTIME_REGISTRY_DIR` keeps runtime
manifests in the production-readable shared registry. With an explicit `PROMI_PROFILE_HOME`, these
development defaults are not applied, so tests and probes remain self-contained under the scratch
root unless they explicitly override another path.

Layout:

```
~/.promi/
  agent/            # handed to Pi as agentDir
    auth.json
    models.json
    settings.json
  promi.sqlite # private general product database; chats and related metadata live here
  conversations.v1.sqlite # Pi durable store: conversation history and pending work
  state/            # exact model-visible durable state root; never store secrets here
    reviews.sqlite  # branch-scoped local review threads and messages
  trusted-directories.json # additional user-approved filesystem roots
  config.json       # product settings and credential grants; never credential values
  user-info.md      # human-readable context used in every chat
  profile-research.md # confirmed, source-backed context found through connected tools
  skills/
    start-of-chat/SKILL.md # Promi-owned instructions read first in every new chat
    task-workspace/SKILL.md # managed shared-task workflow
    background-processes/SKILL.md # managed workflow for persistent commands
  logs/main.log
  cache/providers/
  runtime/instances/ # deterministic latest-state manifests for managed app launches
~/.agents/
  skills/           # user-owned skills shared with compatible agent applications
  prompts/          # user-owned prompt templates (`/name` commands), after the profile's agent/prompts
  workspace/        # shared cwd and permanently trusted root for regular chats
    tasks/
      template.md   # user-customizable seed copied to each task's plan.md
  artifacts/        # user-facing apps, documents, images, reports, and other generated deliverables
~/.well-known/promi/
  <plugin>/         # child folder with an Agent Plugins 1.0 plugin.json (com.promi extension)
  <collection>/     # child folder without plugin.json; its children with plugin.json are plugins
    com.promi/collection.json # optional; only { "displayName" }
```

Chat metadata writes use targeted SQLite transactions with WAL and full synchronous durability;
individual chat changes never replace the whole database. `SessionStore` is exposed through
`packages/core/src/core/chats/session-store.ts`; its schema, migrations and domain operations live in
`packages/core/src/core/chats/session-store/`. Each store keeps a SQLite connection so
`PRAGMA data_version` can invalidate its read cache after another core commits,
and app state polls SQLite’s data version and profile file metadata to publish revision invalidations for external changes.
`ReviewStore` separately owns the versioned `state/reviews.sqlite` schema, enables foreign keys,
full-synchronous rollback journaling, a busy timeout, startup integrity checks, and private
pre-migration backups, and skips invalid externally written rows with diagnostics. Rollback
journaling avoids long-lived sidecar generations for this small model-writable database. At startup
the core makes the profile root `0700` and `promi.sqlite` (with WAL/SHM) and `agent/auth.json` `0600`. The core
atomically locks the resolved profile before opening any database; development launchers refuse the
production profile, and tests require a scratch profile below the system temporary directory.
`ReviewStore` intentionally does not migrate legacy review comments from `promi.sqlite`. Other writes
that must survive a crash (`user-info.md`, `trusted-directories.json`,
`config.json`) go through a temp file and `rename`; the last two also fsync the file and directory.
An unreadable `config.json` or `trusted-directories.json` is never used or overwritten: the core starts
on protected defaults, refuses saves to that file, and reports it in the `bootstrap` resource. The
renderer then blocks with the error, **Try again** (`/app/reload`), and **Reset to defaults**.

## Main Chat personalization

Main Chat is an ordinary general-purpose conversation with no interview, checklist or completion
state. Its prompt is `packages/core/src/core/prompts/main-chat-prompt.ts` plus the Main Chat lines
in `packages/core/src/core/prompts/prompts.ts`. What
Promi knows about the user is `user-info.md`, exposed as the `core.personalization` setting: the
model describes it and updates it with `replace` through `settings`, and every change needs the
user's approval.

- On Main Chat's first turn ("Hi Promi!") or a request to redo the profile, the model reads
  `promi://onboarding.md` (`packages/core/product-docs/onboarding.md`). Edit that page, not code, to
  change the first conversation. Never invent facts the user did not provide, and do not narrate
  tools.
- Research must never include guesses, copied document bodies, or sensitive personal information.
  The user's own accounts, with their consent, may fill the profile once they confirm what was found.
  The open web may not: never search for the person, and never record anything about them they did
  not say or confirm.

Settings uses purpose-based parent groups and one focused page per leaf. Order, labels, search terms
and availability live in `apps/desktop/src/renderer/settings-layout.ts`; `AppSettings.tsx` has an
exhaustive content map, with query/mutation ownership in leaf components. Desktop shows one inset
sheet with a page menu beside the selected page (hidden while Promi is open in the right rail);
mobile uses a compact parent selector and fixed subsection chips. Scope is page copy, not a navigation group.
The You → Profile page's About you section previews and, on Edit, exposes the
complete `user-info.md` through a revision-checked text editor; raw saves remain atomic and may keep
custom YAML fields and Markdown sections. Ordinary chats read the complete `user-info.md` before
every turn and insert it unchanged under a stable User Information
system-prompt section; explicit requests in the current conversation override stored information.

Skills settings reads optional `title` and `disabled` fields from each `SKILL.md` frontmatter.
`title` falls back to a humanized skill name. The host inventory, not self-declared frontmatter,
marks built-in core skills; those skills are always enabled and cannot be toggled. Disabling another skill writes `disabled: true` into that skill's own frontmatter; the
managed `AGENTS.md` tells chats not to follow a skill carrying that marker. Skills remain listed and
invokable so the model can inspect that marker rather than requiring a second enablement registry.
Native bootstrap rewrites the Promi-owned skills (`start-of-chat`, `task-workspace`,
`background-processes`, `cli-partners`) from sources in `packages/core/src/core/prompts/`,
including `packages/core/src/core/prompts/managed-skills/`, on every start, so profile edits do not persist. The
ordinary-chat prompt reads `start-of-chat` before any other action in each new conversation.
Host-owned `hidden` metadata can keep a built-in core skill out of Settings while it remains in
the model’s catalogue. The Settings editor writes only the revision-checked `SKILL.md` of a profile-installed skill.

System-prompt content must remain byte-for-byte stable across ordinary turns so providers can
reuse the cached prompt prefix. It may change only when durable inputs change, such as the selected
session kind, enabled plugins, active tools, user profile, settings, skills, or instruction-file
index. Never put timestamps, turn counters, periodic reminders, transient availability, or other
per-turn state into the system prompt. Deliver turn-specific plugin guidance as an ephemeral
context message after the stable cached prefix instead. Plugin prompt contributions must be
deterministic and ordered so reloading unchanged configuration produces the same prompt.

Prompt content is composed from named, namespaced sections (`packages/core/src/core/prompts/prompts.ts`; plugins add theirs
with `section()` under `host.info.sectionPrefix`). Never search rendered prompt text for delimiters
or rewrite a full prompt string.

## Shared tasks

Non-trivial work can persist across chats under `~/.agents/workspace/tasks/<task-name>/`. Each task
keeps its state in `plan.md`; generated deliverables live separately under
`~/.agents/artifacts/<task-name>/`. The managed `task-workspace` skill creates or resumes the task,
keeps Purpose, High-level todos, Current status, Key context & references, and Outcome current, and
links its generated artifacts by absolute path.

`~/.agents/workspace/tasks/template.md` is seeded once and remains user-customizable. Ordinary chats
use the skill for work with multiple meaningful steps, artifacts, or cross-turn continuity, and not
for direct answers or trivial work.

## Background processes

There is no model-facing Herdr tool.

The read-only `promi://dev/` tree handles work on Promi itself. Its checked-in source is
`docs/development/`; `promi://dev/start.md` tells a model to inspect the dynamic instance identity in
`PROMI_RUNTIME_MANIFEST`, read this file and focused repository documentation, and avoid reloading or
stopping the instance hosting its own conversation.

The managed `background-processes` skill handles work expected to take more than three minutes, run
until stopped, or provide useful live progress or logs. Assuming ordinary host Bash is available, it
selects exactly one manager in order: `hc` when installed and its server answers, Herdr when running inside Herdr or when a user explicitly names a Herdr target, an existing usable Zellij
session, then tmux. Outside Herdr, commands must use the explicitly named target or an ID returned by Herdr, never the focused target. The four manager guides are reference files inside the single
`background-processes` skill, not separately discoverable skills. It reads the selected reference
for command mechanics, avoids taking focus, shuts down every job it started unless deliberately kept, and records stable process identifiers in a shared task
when one exists. The manager owns process
lifetime and logs; Promi does not duplicate that state in a job database.

## Documentation ownership

Promi has four documentation layers. Keep each fact in the narrowest authoritative layer instead of
copying the same prose between them:

1. **Live discovery metadata** — tool definitions, config-registry descriptions and schemas, skill
   metadata, and the plugin manifests in the native catalogue (`packages/core/src/core/system/plugins/catalogue.ts`) are authoritative for what is currently
   installed, enabled, configurable, or callable. Keep short names and descriptions useful for
   discovery. Never mirror dynamic inventories, exact operation schemas, defaults, or plugin lists in
   static documentation.
2. **Bundled product documentation** — `packages/core/product-docs/` is the model-facing,
   installation-independent explanation exposed through `read("promi://start.md")`. Update the
   relevant page whenever a user-visible product behavior, safety boundary, or multi-tool workflow
   changes enough that a model relying on the existing page would answer or act incorrectly. Keep it
   concise and conceptual, link to live discovery for current state and schemas, and do not include
   implementation architecture. New pages must be lowercase Markdown, linked from `start.md` or a
   relevant index, and remain inside this dedicated packaged tree.
3. **Self-development documentation** — `docs/development/` is the model-facing operational and
   architectural guide exposed through `read("promi://dev/start.md")`. It replaces the retired
   `promi-dev` skill. Keep its entry point concise and route focused runtime, plugin, and verification
   detail into linked pages. The core build mounts this source tree at `dist/product-docs/dev/` so
   repository and packaged execution expose the same virtual paths.
4. **Other developer documentation** — this `AGENTS.md` records repository-wide constraints and
   current architecture; focused files elsewhere under `docs/` explain implementation, lifecycle,
   security, and verification details for maintainers. Update these when ownership or internals
   change. They are not exposed through `promi://` unless deliberately moved under
   `docs/development/`.

For an independently packaged plugin, its own README/docs and `plugin.json` metadata own the
plugin-specific behavior and configuration. The manifest description is the short discovery summary;
the plugin documentation is the detailed contract. Do not restate either in bundled product docs.
Add a small product guide only for a stable Promi host concept or cross-plugin workflow that users and
models need to understand, and have it defer current plugin availability and configuration to live
discovery.

Before finishing a user-visible product change, audit the existing `packages/core/product-docs/`
pages. Before finishing a change to self-development behavior, also audit `docs/development/`. For
conceptual product questions, prefer `promi://start.md`; for Promi development, begin at
`promi://dev/start.md`. Use live discovery for current availability, exact schemas, and actions. Keep
both entry points compact rather than turning them into exhaustive references. Update only pages made
stale by the change; do not create a second changelog. When product and developer docs both need
edits, write them at their respective abstraction levels rather than duplicating text. Keep the
virtual-link resolver tests and core package asset checks passing.

### When to update `promi://dev/`

Before finishing any Promi change, ask: **would a model following `promi://dev/` now choose the wrong
file, lifecycle action, safety boundary, or verification workflow?** If yes, update the relevant page
under `docs/development/` in the same change.

Update `docs/development/` when changing any of these:

- runtime-manifest identity, fields, discovery, liveness checks, or process-manager behavior;
- the production-control/development-target topology, profile isolation, launch commands, ports, or
  restart safety;
- what Reload, Restart, HMR, or session rebinding applies to, including safe-boundary deferral;
- how plugins are authored, registered, materialized, trusted, reloaded, or smoke-tested;
- repository no-launch rules, required verification, probes, builds, or test expectations;
- where agents must find repository instructions, Pi documentation, package documentation, or
  renderer-specific rules;
- a new recurring self-development workflow that future Promi chats should follow without relying on
  transcript history.

Do not update `promi://dev/` for a purely internal refactor that leaves those decisions unchanged.
Do not put live PIDs, origins, current plugin inventories, exact tool schemas, or other runtime state
there; point to the runtime manifest or live discovery instead. Keep `promi://dev/start.md` as the
short required entry point, place detail in focused linked pages, and add or remove its links whenever
the page set changes. Because `docs/development/` is packaged, update resolver/link tests and package
asset assertions whenever its mount or required entry points change.

## Plugin-first product capabilities

Before implementing new product functionality, explicitly confirm with the user whether it should be
an independently packaged building-block plugin. When a capability can be expressed through a stable,
general host contract, prefer a proper package loaded through the same plugin mechanism as external
plugins rather than embedding product-specific knowledge in Promi core. Keep transport, authentication,
sandboxing, trust enforcement, session lifecycle, and other host security boundaries in core; expose
only the narrow reusable contract a plugin needs. Do not call something a plugin merely because it has
a Settings toggle: an independently packaged plugin must not depend on undeclared Promi internals or
special-case the other plugins it operates on. If the required public host contract does not exist,
stop and explain the limitation; use a core-owned Settings-plugin facade only as an explicit,
user-confirmed exception and document that it is not an independently portable package. Tool discovery
is currently that exception because Pi exposes registered tool metadata but not generic invocation of
another registered tool. North exposes a virtual catalogue by default and may optionally register
attached tools individually, but the default virtual route still requires the core bridge.

## Security

Security is an explicitly core-owned capability, not a portable plugin. **Settings → Security** shows
the Bash sandbox, the stacked security policies, and the judge; Chat details shows per-chat
overrides. The model reaches the same state through `core.security` (`core.sandbox` is an internal
config entry behind it). Policies are revision-checked in the existing SQLite database
(`security_policy_settings`, `chat_security_overrides`); the old `tool_policy_settings` row is
migrated once and left in place so an older build still reads it.

Every active policy applies to every model tool call in regular chats, Main Chat, automations, and
subagents; the strictest answer (allow, ask, deny) wins. Rules are JSON Logic (with a bounded,
literal `regex` operator over `args.*` and the normalized Bash `command`) or plain-text judge rules
that one judge request answers. The judge uses the selected classifier first, then the selected chat-model fallback if configured and available. The read-only built-in Bash safety policy (`promi:bash-safety`)
denies before any judge or dialog; its rules ship in code and only its active state is stored. Asks
show an *Allow this tool call?* dialog and become denials where nobody can answer. Policies never
change arguments, grant access, or undo work already started; sandbox and filesystem checks remain
authoritative.

Keep evaluation/storage independent of Pi in `packages/core/src/core/security/tool-policies.ts`.
The judge (`judge.ts`), combined decision (`security.ts`) and native permission gateway
(`durable-security.ts`) live in the same directory. The gateway checks tool calls and routes interactive decisions to the approval dialog.
Direct calls, Tool Discovery, and `codemode` use the native permission boundary. A call re-checked after an
approval wait runs deny and allow-list rules only. Subagents decide using their root chat. The authenticated
endpoints are `GET|PUT /app/security/policies`, `POST /app/security/test`,
`GET /app/security/classifiers`, and `GET|PUT /app/chats/:id/security`; global policy state also
belongs to the revisioned `settings` resource. See [`docs/security.md`](docs/security.md) for rule
semantics, limits, and verification workflows.

## Plugins and providers

Native plugins are Agent Plugins 1.0 folders whose `extensions["com.promi"]` block
(`definition.ts`, read field by field in `manifest.ts`, both under
`packages/core/src/core/system/plugins/`) declares presentation
(`displayName`, `category`), `defaultEnabled`, a `native` code entry (contract 1), prompt tool
tiers, one schema-driven `configuration`, UI contributions, a stylesheet, `dataVersion` and
`apiVersion`. Contract-1 code returns a Pi durable extension with tools and namespaced prompt
sections, and may register slash commands; hooks, wraps and task definitions are refused, and a
plugin with an `mcp.json` is withheld. Composer actions, speech outputs and computer providers are
honored only from built-in plugins.

`NativePluginManager` (`packages/core/src/core/system/plugins/manager.ts`) discovers the distribution catalogue,
then `~/.well-known/promi/`, then the profile's
`plugins/active/` ("Built by you"); a child folder without `plugin.json` is a collection. The first
plugin with a given `name` wins. `PROMI_PLUGIN_DIRS` selects an exclusive list of roots. Each field
fails on its own. Loading native code requires consent of its exact content digest
(`packages/core/src/core/system/plugins/code-consent.ts`): a person's own Settings toggle counts, a chat's `plugins`
activation shows the digest and approves exactly that content, and anything else asks in Main Chat.
A loaded root cannot change in place; local plugins change only through `PluginLifecycle`'s
prepare/activate copies. There is deliberately no plugin filesystem watcher: plugins are
discovered at startup and on explicit **Reload**.

Settings → Plugins is one flat list filtered by source chips and grouped by the plugins' own
categories. A plugin's `configuration` declares a `schema`; Promi validates and saves only
schema-owned fields. The generic `model-ref` string format may name a `modelIdProperty` and a
`thinkingProperty` so one grouped model picker edits both; Settings model pickers use
`ModelEffortSelect`, which reuses the composer's `ModelEffortPopover`.

Model providers are host-owned (`packages/core/src/core/models/settings.ts` and
`packages/core/src/core/models/models.ts`), including
OpenAI Codex and Anthropic sign-in. For plugin-owned model providers and collision rules see
[Native plugins](docs/development/native-plugins.md#model-providers-and-pi-provider-packages).

Plugin-facing product behavior must be driven by the plugin system and its discovery metadata. Never
hardcode plugin IDs, plugin-specific setting keys, or lists of plugin-provided capabilities in the
renderer or another host surface. Adding, removing, or changing a plugin capability must flow through
the normal plugin manifest, schema/configuration, app-state, and reload lifecycle without requiring a matching
host-side list or conditional branch. If the existing plugin metadata cannot describe a richer UI,
design and extend the shared plugin UI abstraction first; do not bypass discovery with a one-off
component or duplicated frontend constants.

The Electron capability (`packages/core/src/features/desktop/electron.ts`) calls back to main over loopback HTTP with a bearer token and an
allowlisted Zod body (`get_desktop_context` today). The core never receives Electron APIs or a
generic IPC primitive. The callback URL must be `http://127.0.0.1`.

## Renderer rules

Before writing or reviewing renderer code, read
`.agents/skills/react-typescript-best-practices/SKILL.md` and the rule file for the area you are
changing. It carries the React 19, strict-TypeScript, TanStack Query, and layout rules with worked
examples from this codebase; the points below are the product-voice rules it defers to.

### Progressive loading and a disposable frontend

Treat the renderer as disposable. Closing a tab, refreshing, reconnecting, or opening the same URL on
a second device starts with no trustworthy in-memory state. Durable state, session-tree parsing,
compaction and visibility rules, access control, and authoritative transcript projection belong in
the core. A parked runtime is a performance optimization, never a correctness requirement. The
renderer requests validated projections and renders them; it must not read session JSONL, rebuild the
conversation tree, or load plugins itself.

Design loading as separate milestones rather than one global ready flag:

1. **First paint:** show the stable application frame or an accurate lightweight skeleton
   immediately. When JavaScript startup itself can be slow, the initial HTML/CSS should provide this
   frame before React mounts. A skeleton hides latency; it does not excuse an avoidable waterfall.
2. **Meaningful content:** prioritize the primary resource named by the URL. For
   `?chat=<session-id>`, request and render a bounded read-only trajectory as soon as the authenticated
   core connection exists; do not wait for the model catalogue, sidebar details, plugin hydration, or
   a complete agent runtime.
3. **Interactive:** hydrate the authoritative `ChatSession`, then enable the composer, model
   controls, branch operations, and mutations. Replace the preview with the live protocol snapshot
   without resetting scroll or flashing an empty transcript.
4. **Fully hydrated:** load secondary surfaces such as model metadata, settings, diagnostics, and
   nonessential sidebar details independently and lazily.

Start independent work concurrently. Connection discovery may fan out to trajectory projection,
app metadata, the Pi transport, and lazy catalogues; do not serialize those requests merely because
one component historically owned all of them. Preserve already useful content while a route or live
session changes, and show read-only/reconnecting state instead of clearing the screen.

Keep resource state small. The model catalogue has its own revisioned endpoint and query instead of
inflating unrelated state fetches or invalidations. Cache parsed or projected data in the core when
useful and key it by an appropriate durable revision. Do not weaken authentication, validation, or
deliberate `no-store` security policy merely to obtain browser caching.

Use `docs/development/performance.md` for bounded local metrics, correlation, slow-plugin scratch
workflows and interpretation. Newer explicit navigation must not wait behind an older chat's plugin
startup: acquisition work retains its lifecycle ownership, but only the latest selection can publish.

Measure the milestones separately: HTML first paint, React mount, connection discovery, trajectory
response, first conversation render, Pi connection, runtime hydration, interactivity, and secondary
state completion. A single total-open duration cannot distinguish JavaScript boot, network
waterfalls, plugin startup, transcript transfer, folding, Markdown rendering, or browser layout.
Optimize measured critical paths; use skeletons only to make unavoidable waits legible.

- Write every visible string from the user's side of the screen. The machinery — Pi, the core, the
  agent loop, sessions, runtimes, extensions, snapshots, tokens — is meaningless to the person using
  the app, so it does not belong in a heading, a placeholder, an empty state, or a button. "Pi runs
  the agent loop in the Promi core" is the shape of mistake to watch for: true, and useless to
  the reader.
- An empty state should say what to do next. If there is nothing useful to say, say nothing: a
  second line that only explains how the app is built is worse than blank space. The exception is a
  diagnostic banner, which names the failing component on purpose so a bug report can be specific.
- Do not invent a second streaming protocol. During a turn, update the bounded core projection and let Chord publish its operation batches.
  Chord owns hydration and immutable replicas; never introduce a second transcript reducer or
  send full snapshots on each model delta.
- The conversation layer uses the copied shadcn/ui chat components in
  `components/ui/`: `MessageScroller` owns streaming scroll and turn anchors, `Message`/`Bubble`
  own rows and surfaces, and `Marker` owns status rows. Keep transport and transcript folding out
  of those components. Add or update registry components with the shadcn CLI from `apps/desktop`;
  they are source-owned and may be adapted to this product.
- Add `data-semantic-id` to rendered containers that represent recognizable product concepts or
  component groupings so the structure remains legible when inspecting the live HTML. Use stable,
  human-readable role names such as `data-semantic-id="user-message"` on a user-message container
  or `data-semantic-id="tag-group-title"` on `.chat-group-label`. Put the attribute on the element
  that owns the concept rather than every descendant. Repeated instances may share the same value:
  this is faux component-boundary metadata, not a globally unique DOM id, a React key, or a
  replacement for `data-testid` when a test needs a dedicated selector.
- Tool activity copy goes through `tool-presentation.ts`. Use the presentation registry for short,
  expanded, and grouped descriptions. Keep the original arguments and results available in the
  expanded details; never mutate the protocol transcript to improve display.
- Use Lucide for interface icons; do not add hand-drawn SVGs or Unicode glyphs that imitate icons.
  Prefer source-owned shadcn/Base UI primitives for general controls such as buttons, inputs,
  selects, dialogs, and menus. Keep custom components for product-specific behavior, not generic UI
  infrastructure.
- TanStack Query owns app HTTP resource caches and mutations; Socket.IO sends only volatile section
  revision invalidations, and authenticated HTTP refetches remain authoritative. `ChatClient` and
  `ChatSession` remain live Chord/Pi subscriptions rather than
  being hidden inside query data. TanStack Router owns navigation, with the active chat (including
  Main Chat) in `?chat=<session-id>`, `/onboard` retained as a redirecting legacy alias to Main Chat, and an
  explicit `/automations` route. The workspace layout stays
  mounted across these routes. Unknown paths render a not-found page without opening a chat;
  `/debug` has a standalone unavailable-handler fallback rather than falling through to the workspace.
  Use typed router navigation instead of pathname switches or direct browser-history writes.
  See `docs/navigation.md` for browser/hash history and route-to-chat attachment ownership.
- Chat context menus and archived-chat settings use validated app HTTP metadata. Legacy tag
  assignments are preserved in storage, not exposed for editing or filing. These flows
  must work identically in Electron and the browser surface and use the existing light/dark theme tokens
  rather than an Electron-only native menu.
- A chat's context menu owns its per-chat filesystem access dialog. Keep the shared workspace,
  global roots, and chat-only roots visibly distinct; only chat-only roots are removable there.
- Folder inputs (trusted-directory settings, the Files and Review canvases) use `FolderPicker.tsx`,
  which browses folder names through `POST /app/folders/browse` so Electron, the browser and phones
  share one flow (a system picker cannot reveal an absolute path to a web page). Browsing is a
  presentation capability; choosing still goes through the ordinary trust or open request. The core, not React, canonicalizes the path, verifies it is an existing directory,
  persists it, and enforces it. Per-chat dialogs show inherited roots separately from removable
  chat-only roots; the shared workspace is never removable.
- Settings renders validated `config.json` values and capability availability from app state.
  Never send a secret value to the renderer; it only needs to know whether one is available.
- Do not grow the preload API. The only Electron capability the renderer needs is the core
  connection. A future web client should keep working.
- Voice mode is host-owned (`renderer/voice/`, `components/VoiceMode.tsx`): it records with an
  audio composer action posted with `voice: true` (core requires that plugin's send approval and
  returns `send`), reads replies sentence by sentence from the transcript, and plays WAVs from a
  plugin's `speechOutput` hidden tool via `POST /app/sessions/<chat>/speech/<plugin>/<id>`
  (`packages/core/src/core/system/contributions/speech-output.ts`), falling back to `speechSynthesis`. Plugins supply only the voice; keep
  sentence splitting, playback and interrupts in Promi.
- Plugin composer actions (`composerAction` contributions; dictation is one) are host-owned: the
  renderer draws the buttons (overflow menu past two on a phone, three wider), collects the input
  itself (recording with `MediaRecorder` → 16 kHz mono WAV with silence skipped by `speechSeconds`
  in `@promi/protocol`, the system file picker, the selection, or nothing), and posts JSON to
  `POST /app/sessions/<chat>/composer-actions/<plugin>/<id>`. The core rechecks the input, gates
  `send` on the per-plugin approval in `composer-send-approvals.json` (revocable in Settings →
  Plugins → Access), writes files under `cache/composer-actions/`, and calls the plugin's own hidden
  tool itself, refusing a tool from another source. Insert and replace never send. Unknown `input`/`result` values skip only that action
  with a diagnostic; `page` is reserved. Main denies every Chromium permission request except
  `media` for audio only, from the app page's main frame, while an audio action is offered (`apps/desktop/src/main/media-permissions.ts`); macOS then asks for its own consent
  (`NSMicrophoneUsageDescription`). Contract: promi://plugins/composer-actions.md. Core
  **Voice** (`packages/core/src/features/voice-mode/voice.ts`, settings `core.voice`, its own
  Settings page) supplies dictation and local speech output. Local speech is gated by `liveVoice`
  (recommended by default; an explicit saved opt-in is still required for synthesis). Fresh users
  use browser/device speech without a model download or Python worker until they opt in.
  Optional `speechOutput.setup` metadata offers a first-entry choice when its boolean
  `enabledBy` setting has no saved value. Discovery lists setup offers separately via `setup`;
  they are not synthesizable voices. The renderer saves yes/no through ordinary settings,
  respects saved choices across devices and points declined users to Settings. No plugin IDs or
  model-download logic belong in the renderer.
  Voice is core, not a plugin; its retired plugin settings and approved Vault key migrate once.
  Native distribution entries and their packaged files are tracked in `packages/core/native-distribution-build.ts`
  and `apps/desktop/scripts/native-distribution-assets.mjs`.
- Everything crossing a process boundary is validated with Zod at the boundary
  (`@promi/protocol`).
- Theme is `light` | `dark` in `localStorage` (`promi-theme`).

## Reading what the user's session did

Local browser development exposes `/debug?chat=<chat-id>` as a read-only, searchable view of all
saved transcript entries in file order. It preserves reasoning/text/tool chronology, includes
alternate branches and compactions, and never hydrates an agent. Production browser launches require
`PROMI_TRANSCRIPT_DEBUG=1`; Tailscale launchers always disable it. The authenticated core endpoint is
`GET /app/sessions/:id/debug`, available only when explicitly enabled by the host. See
`docs/transcript-debug.md` for security, storage, and snapshot limits.

The app is heavily instrumented precisely so its behaviour can be reconstructed after the fact.
Prefer reading these over asking the user to describe or paste anything:

| Source | Path |
| --- | --- |
| Full transcript, including tool calls and arguments | `~/.promi/conversations.v1.sqlite` (Pi durable store; read a copy, never the live file) |
| Product database and chat index (ids, titles, kinds) | `~/.promi/promi.sqlite` |
| Human-readable context Promi uses in every chat | `~/.promi/user-info.md` |
| Confirmed context found through connected work sources | `~/.promi/profile-research.md` |
| Core and main-process diagnostics | `~/.promi/logs/main.log` |
| Renderer console and Electron crashes | `/tmp/prom-electron.log` |

The stored transcript usually settles questions the logs cannot: it shows what the model actually said
and which tool arguments produced it, which distinguishes a prompt problem from a code problem.

## Things that have already cost hours

- **A second instance may lose the profile lock.** Identify the owner using its runtime manifest
  and verify PID liveness. Never use a broad process-name kill, delete a live lock, or stop the
  instance hosting this conversation. Ask the user to stop the exact intended instance before
  another launch; do not mistake a live owner's lock for stale state.
- **`await app.whenReady()` at the top level of an ESM main entry never resumes.** The process
  hangs with no output at all. Use `app.whenReady().then(...)`.
- **A core spawned against a half-written `dist` dies on "Extension path does not exist".**
  `serve.mjs` and the native plugin entry points are separate outputs of one build, so there is a
  moment when the core exists and its extensions do not. The dev scripts therefore await a
  one-shot core build before starting anything, and the core's `vite.config.ts` only sets
  `emptyOutDir` when it is not watching, so a rebuild never deletes a file a restarting core is
  about to import.
- **Zod rejects duplicate discriminator values at parse time, not at construction.** Two union
  branches sharing a `type` makes `safeParse` throw instead of return, which looks like messages
  vanishing rather than like a schema error.
- **Piping Electron's stdout through `tail` hides everything until exit.** Write to a file instead.
- **Bundling the `electron` package** makes the app import the installer shim. Keep it external.
- **Watching `user-info.md` itself** stays attached to a replaced inode after an atomic rename.
  Watch the parent directory and filter on the basename.

## Conventions

- Paths come from `@promi/config`. Do not join profile paths by hand.
- Everything crossing a process boundary is validated with Zod at the boundary.
- Pi tool parameters are TypeBox, not Zod.
- The Electron main process has no Pi dependency; all agent work happens in `@promi/core`.
- Core stdout is a protocol, not a log. Never `console.log` from `packages/core/src/core/lifecycle/serve.ts`.
- UI copy and the agent's voice obey one rule: address the user, never explain the implementation.
  The renderer must not name internals, and the agent must not narrate its tools or its brief.
- New desktop-only tools go through `ElectronCapabilityServer` as an allowlisted operation, then
  the native `desktop` tool (`packages/core/src/features/desktop/electron.ts`). Do not hand the core an Electron import.
- Tests that need a profile inject `home` or `PROMI_PROFILE_HOME`. Never touch the real
  `~/.promi` from a test or probe.

## Environment

| Variable | Purpose |
| --- | --- |
| `PROMI_PROFILE_HOME` | Absolute profile root (scratch / tests) |
| `PROMI_PROFILE_DIRNAME` | Directory name under home (default `.promi`) |
| `PROMI_SHARED_AGENTS_DIR` | Absolute shared workspace/artifact/skill root (default `~/.agents`) |
| `PROMI_CORE_ENTRY` | Override `serve.mjs` path |
| `PROMI_RUNTIME_MANIFEST` | Absolute path to this launcher's deterministic latest-state runtime manifest |
| `PROMI_RUNTIME_REGISTRY_DIR` | Shared directory in which managed launchers publish runtime manifests |
| `PROMI_MAIN_CHAT_GREETING` | Set to `0` to suppress the visible "Hi Promi!" opening of a fresh Main Chat |
| `PROMI_USER_INFO_FILE` | Set by the core to the resolved `user-info.md` path |
| `PROMI_PROFILE_RESEARCH_FILE` | Set by the core to the resolved profile research path |
| `PROMI_PROVIDER_CACHE_DIR` | Reserved profile-local cache directory for provider data |
| `PROMI_ELECTRON_CALLBACK_URL` / `_TOKEN` | Set by Electron main when the capability server is up |
| `GH_TOKEN` | Optional GitHub CLI credential; when absent, enabled config falls back to the host's `gh auth token` |
| `PI_CODING_AGENT_DIR` | Set by the core to `paths.agentDir` |

## Where to change things

| If you are changing… | Start here |
| --- | --- |
| Main Chat prompt | `packages/core/src/core/prompts/main-chat-prompt.ts`, `packages/core/src/core/prompts/prompts.ts` |
| Main Chat opening message | `packages/core/src/core/chats/service/notifications.ts` |
| Chat lifecycle | `packages/core/src/core/chats/service.ts` and `packages/core/src/core/chats/service/` |
| Chat metadata, schema or persistence | `packages/core/src/core/chats/session-store/` |
| Application composition, tools per kind, model warmup | `packages/core/src/core/lifecycle/bootstrap.ts` |
| Product tools and their owners | `packages/core/src/core/system/product-tools/` |
| Native plugins and plugin building | `packages/core/src/core/system/plugins/` |
| Auth, loopback bind, app HTTP | `packages/core/src/core/transport/websocket-listener.ts` and `packages/core/src/core/transport/routes/` |
| Core HTTP and state schemas | `packages/protocol/src/core/` |
| Product configuration definitions | `packages/core/src/core/config/`; tool-side ownership in `packages/core/src/core/system/product-tools/config-owner.ts` |
| Model-facing product explanations | `packages/core/product-docs/`; keep current inventories and schemas in live discovery metadata |
| Promi self-development guidance exposed as `promi://dev/` | `docs/development/` |
| Other developer architecture and implementation guides | `AGENTS.md` and the relevant focused file under `docs/` |
| Automation persistence, scheduling, and execution | `packages/core/src/features/automations/store.ts`, `packages/core/src/features/automations/manager.ts` |
| Automation API and UI | `packages/core/src/core/transport/routes/automations.ts` and `apps/desktop/src/renderer/components/AutomationEditor.tsx` |
| Chat UI | `apps/desktop/src/renderer/`; composer internals in `apps/desktop/src/renderer/components/composer/` |
| Window, supervision, native capability | `apps/desktop/src/main/` |
| Profile directory names | `packages/config/src/constants.ts` only |
