# Pending work and conversation activity

## Ownership and recovery

Pi Durable owns the inbox, submission lifecycle, placement, and conversation history in
`conversations.v1.sqlite`. A queued input lives in `InboxDoc`; its submission holds identity and
status, not a second copy of its content. There is no product queue table or separate drain loop.
[ChatMessages](../packages/core/src/core/chats/service/messages.ts) handles human admission,
including host and plugin commands. Ordinary messages use native follow-up semantics. Steering is a
separate admission that may interrupt a wait. Queueing a follow-up does not cancel a tool or dialog.

[Runtime queue operations](../packages/runtime/src/queue.ts) implement edit, reorder, withdrawal and
forced send for both entry points. The [product adapter](../packages/core/src/core/chats/queue.ts)
requires product readiness and model authorization in each transaction. This checks the current
branch, product row identity, history import and read-only fences even when returning a receipt.
Standalone `PromiRuntime` operations use their own directory and sealed-history checks. They are not
a substitute for the product adapter.

The [chat projection](../packages/core/src/core/chats/projection.ts) exposes ordinary inputs in
`pendingWork` over Chord. IDs derive from the native conversation and submission, not queue position.
Rows carry text and image count, not image data. Plain inputs and inputs with only the supported
`promi.user-clock` metadata are ordinary. Native writes, submitted form answers and other protected
entries cannot be edited, removed or force-sent as ordinary messages.

## API

The [authenticated routes](../packages/core/src/core/transport/routes/messages.ts) are relative to
`/app/sessions/:id`:

- `POST /messages` admits a message. `POST /interrupt` steers instead of force-sending existing drafts.
- `PATCH /queue/:itemId` takes `{ text, expectedText }`. The transaction compares the current text
  and preserves position, metadata and images. Product edits require nonblank text, at most 60,000
  characters, without a leading slash. Editing never pauses delivery; a stale edit fails rather
  than overwriting another client or modifying a placed input.
- `PUT /queue/order` takes `{ ids }`, a permutation of the whole current inbox. Missing, duplicate or
  stale IDs fail without mutation. Even an unprojected entry cannot silently disappear on reorder.
- `DELETE /queue/:itemId` resolves the pending ordinary input under the gate and asks Pi to withdraw
  that exact submission in that conversation. A placement race is a conflict, not deletion of history.
- `POST /queue/send` takes `{ ids }` with 1–1,000 distinct pending ordinary IDs. Send now selects one;
  a batch is one user turn. Request order does not reorder the selected inputs.

## Forced send

Each entry point serializes force sends per **public chat ID**, starting before conversation lookup
and ending after admission. This is not a global lock or a lock on edits. The inbox can change while
waiting for cancellation, so the operation has two guarded commits:

1. Check the receipt first. For new work, check membership, ordinary input eligibility and the
   product size limit, and capture only the current run and compaction task IDs. Abort those tasks
   and wait for Pi's cancellation boundary outside the transaction. `Conversation.abort()` would
   also withdraw queued drafts. Cancellation cannot undo an external tool effect.
2. Repeat authorization, receipt lookup and selection checks against the current inbox. Concatenate
   the selected text and image blocks in inbox order, retaining the first input's identity and
   metadata. The product limit is `32 * 1024 * 1024` characters of serialized JSON content. Expose
   only the combined input to Pi's transactional `continue`, settle the other selected submissions
   as `unanswered`/`combined`, restore unselected entries in order and record the receipt in that
   same transaction. Failure rolls back the combination, not an already completed cancellation.

A receipt is conversation-scoped, keyed by the SHA-256 hex digest of the JSON array of sorted public
IDs. Keep both v1 families and payloads: `promi.product-force` stores `submission` and
`promi.force-queue` also stores `selected` native IDs in inbox order. Pi's request ID remains
`promi:force:<digest>`. An explicit retry after a lost acknowledgement returns the recorded admission
without interrupting again. A native request without a matching receipt is uncertain; do not combine,
settle, or automatically retry those drafts. A receipt proves admission, not successful model delivery
or exactly-once external effects. Stop preserves queued drafts. Reconnect reads durable state rather
than replaying client mutations.

## Activity presentation

Question-form tool output starts expanded, with a persistent collapse header matching the tool/reasoning styles. The `ui` tool offers the model only `kind: "questions"`; inline layouts and reply forms use response-native XML UI, and larger HTML is written to a file and presented in the side canvas. New calls require a `title`: a short, nonblank user-facing heading of at most 120 characters, such as “Choose a delivery date.” It is retained in the tool-call arguments; older untitled calls fall back to Questions. Transcripts from before this change may contain inline HTML or file calls; those still render as HTML preview or Interactive HTML, with their original height, resize and full-screen controls, but can no longer be answered. Collapsing hides rather than unmounts the content, preserving iframe and form state.

Active work displays **Working for 12s** or **Working for 2m 10s**. The elapsed display updates once per second, including the initial waiting marker and text-only responses. When collapsed, the active work section keeps only its latest tool summary visible until visible assistant text follows that work. Earlier commentary does not hide subsequent tool work, and empty streaming text does not hide the preview. Expanding restores the full history. The preview does not instantiate inline forms; the original forms remain mounted in the hidden, inert details. Completed work retains its **Worked for …** summary and hides the preview when collapsed.

## Verification

- [Runtime queue](../packages/runtime/test/queue.test.ts): concurrent duplicate sends, native placement,
  attachments and Stop/reopen. [History admission](../packages/runtime/test/history-admission.test.ts)
  checks standalone import fences.
- [Product queue](../packages/core/test/native-product-queue.test.ts): real product adapter and scratch
  Pi SQLite, including protected entries, ordering, stale edits, withdrawal, receipt retries after
  reopen, authorization changes, size checks, rollback and uncertain requests.
  [Product state](../packages/core/test/native-product-state.test.ts) covers partial import refusal.
- [Built pluginless workflow](../packages/core/test/pluginless-native.e2e.mjs): authenticated edit,
  reconnect, Stop and explicit send through the service and client. This separate workflow requires
  a matching build; adapter tests alone do not verify transport or UI.
