# Subagent Canvas monitor

Status: historical proposal for the retired subagent integration. Current subagent execution is owned by `packages/core/src/native-subagents.ts`.

## Decision

Show subagent status in an **Agents** tab in the right-side Canvas. The tab belongs to the Canvas
host, but its contents always belong to the currently open conversation. Switching conversations
while Agents is selected keeps the tab selected and replaces its contents with the new
conversation's subagents.

This is a monitoring surface, not a second transcript. It should answer:

- Which tasks did this conversation delegate?
- Which are queued, running, or finished?
- Is each task still making progress?
- Where can the user inspect a task's activity or result?

## Product behavior

Agents appears alongside the persistent Todo and Files tabs. It remains available when the current
conversation has no subagents and shows an explicit empty state:

> No delegated work in this conversation.

The selected Canvas tab is application presentation state. If Agents is selected when the user
switches conversations, Agents remains selected. The tab's records are not retained or copied by
the renderer; they are selected again from authoritative activity state using the new conversation
ID.

Initial rows should show only facts the runtime owns:

- Agent kind and ID
- Assigned task description
- Status: queued, running, completed, failed, or cancelled
- Turn count and configured turn limit
- Tool-use count
- Elapsed time, or total duration after completion
- Whether a completed result has been collected by the parent

Do not invent progress percentages. A turn count is activity, not an estimate of percent complete.
Likewise, do not show a “current action” until the subagent package exposes a stable activity field;
deriving one by scraping a child transcript would be brittle and misleading.

Completed records should remain visible for the same retention period as the package's public
records. The UI may group or collapse finished work, but it must not introduce a separate renderer
retention policy.

## State ownership

```mermaid
flowchart LR
  Child[Subagent runtime] -->|typed snapshots and invalidation| Registry[Core subagent activity registry]
  Registry --> Activity[Revisioned activity state]
  Activity -->|select by parentSessionId| Agents[Agents Canvas tab]
  Chat[Active conversation ID] --> Agents
```

The renderer never calls subagent tools, polls child session files, or reconstructs parentage. The
core publishes bounded, serializable snapshots. The Agents view reads the activity resource at the
leaf and selects records whose `parentSessionId` matches the Canvas session ID.

Subagent activity is presentation state, not conversation content. It must not be appended to the
parent transcript. Completion also remains passive: finishing a child does not inject a message or
start another parent turn.

## Package contract

The current `SubagentRecord` contains status and useful metrics but does not identify the parent
session, and `SubagentsService` offers snapshots without a subscription mechanism. Add two general
capabilities to `@gotgenes/pi-subagents`:

```ts
interface SubagentRecord {
  // Existing fields omitted.
  parentSessionId: string;
  resultCollected: boolean;
}

interface SubagentsService {
  // Existing methods omitted.
  subscribe(listener: () => void): () => void;
}
```

`parentSessionId` is an immutable spawn-time fact and belongs in the package's public record. The
subscription is an invalidation signal: consumers call `listAgents()` for a fresh by-value snapshot
rather than receiving mutable records through events.

Promi currently has child-to-parent identity bookkeeping for filesystem policy. Do not turn that
short-lived permissions registry into the UI source of truth. It is keyed by child session and is
removed when that child session is disposed, while the public subagent record can remain available
for result collection. Parent identity should travel with the retained record instead.

If upstream does not accept these additions, carry the smallest possible pnpm patch and document it
with the other Promi changes to the package. Do not reimplement scheduling, retention, or child
session ownership in Promi.

## Core integration

Add a small process-level registry that tracks the `SubagentsService` belonging to each parent
conversation. A chat runtime registers its service when its extension starts and unregisters it
when disposed. Parked runtimes remain registered while their background agents may still be active.

The registry:

1. Subscribes to each registered service.
2. Reads fresh records after an invalidation.
3. Publishes one bounded activity snapshot containing `parentSessionId` on every record.
4. Notifies `CoreAppState` to advance the `activity` revision.
5. Removes records when the owning package removes them according to its retention policy.

Extend the protocol's activity schema with a discriminated, bounded subagent record schema. Validate
at the core/renderer boundary and keep child results and transcript bodies out of the activity
resource. The result body should continue to flow through `subagent_check_result`; a future activity
inspector may use a separate authenticated endpoint for a bounded child trajectory.

The core should expose records for every active or retained parent so background work continues to
update even while another conversation is open. The renderer performs the final selection for the
active Canvas session.

## Plugin and Canvas registration

Do not add a Subagents-specific conditional to the application shell. The Subagents built-in plugin
should declare an Agents Canvas contribution, and the Canvas host should build its product tabs from
the same validated contribution registry used for other Canvas kinds.

The compiled renderer still owns the safe `AgentsCanvas` component. Plugin metadata selects that
known component kind and supplies user-facing label and availability; it cannot provide React code
or arbitrary props. Disabling the plugin removes the contribution after the normal user-triggered
reload.

This keeps discovery declarative without pretending an untrusted package can inject renderer code.

## Renderer behavior

The Canvas workspace is already keyed by the active conversation ID, so switching conversations
remounts its session-owned contents. Preserve that boundary.

Split Canvas state into two categories:

- **Host presentation state:** selected persistent tab, panel width, and collapsed state. This may
  survive conversation switches in renderer storage.
- **Conversation data:** files, presentations, and subagent records. This is always keyed by the
  current conversation ID and comes from core state.

Only the persistent tab ID needs to move outside the conversation-keyed Canvas session. Do not lift
the tab contents or subagent records with it. Non-persistent file and presentation tabs may continue
to reset when the conversation changes unless a separate product decision introduces per-chat tab
restoration.

`AgentsCanvas` should own its activity-state query and stable selector. The application shell should
not fetch subagents and pass a growing prop bundle through Canvas. A conversation switch should
produce one of three clear states:

- Records for the new conversation
- A loading state while the new activity snapshot is fetched
- The empty state after a successful fetch with no matching records

Never briefly display records from the previous conversation.

## Activity inspection

The first version does not need full child transcript navigation. Each record can offer:

- **View activity** for a bounded, read-only trajectory when that endpoint exists
- **View result** after completion, using a product read path rather than calling the model tool
- **Copy ID** for steering or result retrieval through chat

Steering, cancellation, and result collection are separate product decisions because they mutate
subagent state. Do not smuggle them into the first monitoring-only implementation.

## Delivery order

1. Extend the package record with parent identity and result-collection state.
2. Add a service invalidation subscription and verify queued, running, terminal, resumed, and
   retained-record transitions.
3. Add the core registry and revisioned activity schema.
4. Register the Agents Canvas contribution declaratively with the Subagents plugin.
5. Implement the conversation-filtered Agents view and its empty, loading, and error states.
6. Preserve the selected persistent Canvas tab across conversation switches.
7. Add bounded read-only activity or result inspection only after the status monitor is stable.

## Verification

Prefer an end-to-end core test with the real subagent extension and a deterministic provider. The
test should create two parent chats, spawn children from both, change child states, and verify that
the activity resource preserves the correct parent association through completion and retention.
Do not mock `SubagentsService` merely to assert that callbacks were called.

Renderer tests should cover Promi-owned behavior rather than browser mechanics:

- Selecting records by conversation ID never returns another chat's children.
- Switching the Canvas session while Agents remains selected renders the new records or empty state.
- Disabling the plugin removes its declared Canvas contribution after reload.
- A stale activity response cannot replace a newer conversation's records.

Always run `pnpm test`, `pnpm typecheck`, and `pnpm --filter @promi/desktop build` when this plan is
implemented.

## Acceptance criteria

- Agents remains selected when the user switches conversations.
- The tab shows only subagents spawned by the currently open conversation.
- Background progress continues updating while its parent conversation is not open.
- Returning to a conversation shows its current running and retained terminal records.
- A conversation with no subagents shows a stable empty state, never the previous chat's records.
- Parent identity comes from the subagent runtime contract, not renderer inference.
- Subagent activity does not enter the transcript or trigger a parent turn.
- The Subagents plugin contributes the tab through validated plugin metadata rather than an
  application-shell conditional.

## Out of scope

- Editing or replaying a child transcript
- Automatic completion notifications
- Automatically starting a parent turn when all children finish
- Renderer-owned subagent retention
- Estimated completion percentages
- Arbitrary plugin-provided React components
