# Automations v1

An automation is a trigger plus one prompt. It does not own or reuse a target chat. Every trigger
creates a fresh, durable regular chat, and the prompt is submitted as that chat's first user turn.
There is deliberately no separate saved system prompt: a second, less visible instruction field let
edits to the visible prompt silently conflict with what runs actually followed. Migration 30
prepends each former system prompt to its prompt, separated by a blank line, bumps the revision,
and drops the column.

## Triggers

- A manual trigger never starts on its own. It runs only from **Run now**, the authenticated run endpoint, or a confirmed `automations_trigger` model-tool call. Manual definitions may include an optional JSON Schema Draft 2020-12 object `inputSchema`. If set, every manual run (UI, API or tool) must supply a JSON `arguments` object that validates against it, including required fields. Missing or invalid input is rejected before a run/chat exists. Definitions without a schema reject arguments. The schema is bounded to 16 KB, 16 levels and 512 nodes; only local schemas are supported (no `$ref`/`$dynamicRef` or user regex keywords). Arguments are likewise bounded to 16 KB, 16 levels and 512 nodes. A validated object is appended to the saved prompt as clearly labeled untrusted JSON data, never interpolated into instructions.
- A schedule stores a cron expression and an explicit IANA timezone. The user's default timezone
  is saved in product settings, initialized once from the browser, and editable in General Settings.
  Chat-created schedules and new editor drafts use that default unless overridden. Existing schedules
  retain their stored timezone even if the default changes. A chat must ask when no saved default or
  explicit timezone is available; it must never silently use the server/VM timezone. The renderer
  translates cron to readable text and shows the schedule's editable timezone. Jobs exist only while the Promi core is running and are reconstructed
  at boot; v1 does not replay occurrences missed while Promi was stopped.
- “Run now” creates the same kind of independent run with a `manual` run record regardless of the definition's trigger kind. It remains available for a paused automation; pausing suppresses schedule triggers.

Webhook triggers were removed: their secret-path route was the only exception to browser password
login and core bearer authentication. The v28
migration turns any existing webhook definition into a paused manual automation; its run history
keeps the `webhook` trigger label. The `automations.webhook_token` column remains only because it is
`NOT NULL UNIQUE` in the existing schema and authorizes nothing.

## Runs and visibility

Definition and run lifecycle records live in `promi.sqlite`. A queued run moves through `running`
to `completed` or `failed`, and unfinished runs are marked failed after a core restart. Schedule jobs
are process-local Croner jobs reconstructed from the durable definitions at boot. Each accepted
trigger starts an independent chat; v1 does not prevent overlapping runs, queue missed runs, or retry a failed run automatically.

Run chat visibility is an automation setting:

- `listed` produces a normal sidebar chat.
- `hidden` uses the existing temporary-chat behavior. The chat remains durable and openable by its
  run link but is absent from product discovery, organization, search, and the sidebar.

Deleting an automation removes its definition and run records. Already-created chats remain normal
durable conversations.

## Execution semantics, models, tools, and access

Every automation stores an explicit model provider/model ID and thinking level. The editor exposes
both settings, and chat-created automations default omitted values to the managing chat's current
model and thinking level before confirmation. Runs fail clearly if their saved model is unavailable
or their thinking level is unsupported; Promi does not silently switch execution settings. Legacy
definitions without execution settings remain readable and use the ordinary default until edited.

Promi adds fixed, core-owned automation-run guidance to the system prompt of every run chat.
Runs are non-interactive: they do not read `start-of-chat`, organize their hidden run chat, create a
task workspace merely for bookkeeping, ask questions, or wait for user input. They make a safe
best-effort attempt and report unavailable data while remaining subject to normal consent, security,
trust, and tool-policy constraints.

Automation runs otherwise inherit enabled plugins, trusted directories, and credential policy.
Their tool catalogue omits `automations_write`; other tools follow the regular-chat policy. There is
no per-automation tool allowlist or filesystem policy yet. The saved prompt can tell the model how
to work, but it is not a security boundary and cannot restrict tool access.

## Model tools

Automation tools are an explicitly core-owned capability, sharing `AutomationManager` with the UI
and authenticated API rather than a portable plugin or a separate persistence path.

- **Pinned `automations_read`** replaces `automations_list`. `kind: "list"` searches names and pages
  metadata (default 20, maximum 50), including revisions and the saved default timezone. `kind:
  "definition"` reads both prompts for an exact ID. `kind: "history"` pages one definition's run
  metadata, with status, timestamps, errors and chat IDs. Page responses include `nextOffset` when
  more results exist. Stored prompts
  and errors are data, not instructions for the managing chat.
- **Pinned `automations_write`** creates, partially updates or deletes one definition. Update/delete
  require the revision from a definition read. Create and update also require a concise,
  presentation-only `confirmationSummary`; the renderer shows it prominently and places the exact
  core-validated configuration or patch in expandable JSON details. Every model write—including
  pause/resume and a no-op—requires renderer confirmation. Create/update validate cron and timezone
  before asking; approval freezes the proposed values and cannot overwrite a newer definition.
  Updating a schedule without a timezone preserves its current timezone; creating a schedule uses
  the saved default.
- **Pinned `automations_trigger`** manually starts any definition, including paused automations. Because it takes an automation ID, a chat reads its definition and optional input schema before calling it. When a schema exists, the tool requires matching `arguments`; validation occurs before the confirmation card, which shows both saved definition and supplied input. For missing or schema-invalid arguments, the tool error includes an exact `automations_read({"kind":"definition","id":"…"})` call to inspect the latest schema before retrying. Approval binds to the durable revision and exact arguments. A changed or deleted definition requires a fresh invocation; no new chat starts under stale approval.

Automation-created chats get read and confirmed trigger, **not write**. Durable run-chat provenance
survives automation/history deletion and core restart. Ordinary regular chats get all three tools;
Profile does not. Tool policies are rechecked after approval waits as well as at invocation. Direct
UI save/run actions retain their existing consent semantics; model writes use the interaction broker.

## Revisions and API writes

Definitions have monotonic integer `revision` values starting at 1. The v11 database migration
preserves existing definition data, seeds revisions, and backfills run-chat provenance. The v12
migration adds explicit execution settings and notification-attention metadata without rewriting
legacy definitions. The v16 migration adds a nullable JSON Schema column to existing automation definitions; existing runs and definitions retain their behavior. Updates and
removals use atomic revision comparisons in SQLite. Scheduler changes occur only after successful
persistence; rejected mutations leave the schedule intact.

Authenticated PATCH/DELETE `/app/automations/:id` and POST `/app/automations/:id/run` require
`If-Match: "<revision>"`. The client passes the revision the user actually viewed. Missing, invalid
or stale revisions reject the operation. Run admission checks the approved revision in the same
transaction as its run record. Run timestamps/status updates do not change the definition revision.
The editor retains unsaved drafts if another chat changes the definition and requires explicitly
loading the newer version rather than overwriting it.

## Cross-chat work

The chat-organization plugin exposes two Pinned tools to automation runs and ordinary chats:

- `threads_read({ kind: "messages", chat_id, offset?, limit? })` pages visible user and assistant
  messages from one durable transcript.
- `threads_read({ kind: "notifications", chat_id, offset?, limit? })` pages structured attributed
  updates with urgency, source, run/automation, and optional project-event provenance.
- `threads_read({ kind: "search", query, chat_ids? })` searches visible conversation text,
  optionally restricted to exact chat IDs. Hidden chats participate only when their IDs are explicitly supplied.
- `threads_write({ kind: "send", messages: [{ chat_id, message }] })` is a compatibility alias for
  an urgent attributed model message. It may start work but never creates a human user-role message.

None of these reads exposes reasoning, tool calls, or tool results.

Promi exposes the Direct `notify` tool for new cross-chat delivery. `kind: "chat"` targets a known
chat; `kind: "project"` is accepted only from a project child and infers its coordinator. Both append
a durable, context-visible `promi.notification` custom message with core-inferred provenance. An
urgent update requests one immediate safe-boundary review; non-urgent updates share one trailing
fifteen-minute review deadline per destination. An ordinary human-authored destination turn consumes
the pending batch because the model receives those updates in context. Notifications render as
compact attributed rows, update chat activity/attention, and never interrupt active work or pretend
to be the user. Automation runs retain their run and definition provenance. Automatic wake chains
are bounded to two hops. Slack and other external delivery kinds remain out of scope.

## Renderer

Automations are a standalone `/automations` page, not a Settings view. The overview has live
search and All/Enabled/Paused filters; each row shows the trigger, next run, latest run and
revision-bound run/pause/edit/delete actions. Selecting a definition opens its schedule, prompt,
model/thinking and run history, with links to each run's independent chat. The create/edit view
uses a raw CRON input with its readable interpretation directly beneath it and an explicit timezone;
manual definitions expose an optional JSON Schema editor. For a definition with a schema, **Run now** opens a JSON input dialog and shows validation errors without creating a run; the details view can display the saved schema.
there is no date/time picker or speculative next-run preview. It retains model/thinking controls
but does not show enabled/run-chat visibility switches. New
definitions are enabled and hide run chats from the chat list by default; editing preserves the
enabled state and visibility. Pause/resume remains available in the definition actions.
Changes save directly, preserving unsaved drafts on revision conflicts. Model-requested writes
separately use the shared confirmation card: a concise summary remains visible, exact JSON is
collapsed under reviewable details, and the action button names the operation. The editor offers
manual and schedule triggers.
