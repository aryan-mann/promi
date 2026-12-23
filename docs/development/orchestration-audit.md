# Orchestration audit — 2026-11-06

> Historical audit. The SQLite wait runner and its dedicated tests have since been retired. Live scheduling is owned by `packages/runtime/src/` and projected by `packages/core/src/core/scheduling/schedule-view.ts`.

This is a source-backed design review, not a measurement of production latency. It excludes a runtime replacement. The immediate aim is less work on the core event loop and clear ownership of durable wakeups.

## Findings, ordered by leverage

| Priority | Location | Finding | Action |
| --- | --- | --- | --- |
| P1 | `packages/core/src/core/scheduling/deferred-waits.ts`, `packages/core/src/core/scheduling/deferred-wait-store.ts` | Scheduling previously loaded and decoded every pending reminder and condition script to choose one deadline, then loaded them again to select due work. This is unnecessary synchronous SQLite and JSON work on the same event loop as chat admission. | Implemented indexed lightweight next-eligible selection. Payloads load only when claimed; the existing `(status, due_at)` index selects deadlines while active chats are excluded. |
| P1 | `deliverDue` in `packages/core/src/core/scheduling/deferred-waits.ts` | Checks and deliveries previously ran serially. One condition check could consume its 60-second deadline before a different chat's due reminder was considered. | Implemented ongoing bounded admission: four active chats, at most three condition-check tasks, and one operation per chat. One slot remains available to ordinary reminders. A timer selects the next eligible deadline while checks run; settlement immediately admits eligible work. Shutdown aborts checks and awaits every admitted promise. |
| P1 | `trigger`, `execute`, `publish` in `packages/core/src/features/automations/manager.ts` | Presentation subscribers previously could throw through durable run creation and transitions, preventing execution or leaving a run marked running. | Implemented observer isolation, matching DeferredWaitManager. Focused manager/store tests prove both successful and failed runner outcomes survive throwing observers and later observers still receive transitions. |
| P2 | Schedules in `packages/core/src/core/lifecycle/platform-composition.ts`, notifications in `packages/core/src/core/chats/service/notifications.ts`, and `executeAutomation` in `packages/core/src/core/chats/service.ts` | Several sources acquire a runtime, manage lifecycle ownership, and deliver work, but their recovery semantics differ legitimately. A single generic workflow engine would hide those distinctions. | Keep source-specific records; consolidate only repeated runtime ownership mechanics after enumerating their invariants. |
| P2 | `packages/core/src/features/automations/store.ts`, migration 28 in `packages/core/src/core/chats/session-store/schema.ts` | Retired webhook columns remain in storage; current runtime supports manual/cron triggers. The schema residue is not evidence of an active webhook service. | Leave historical migration compatibility alone. Introduce an explicit authenticated event boundary only when implementing a real source. |

## Minimal primitives

Use these existing behavioral boundaries rather than introducing another execution framework:

1. **Run:** one bounded unit of work owned by an existing chat runtime or upstream child session. It has a cancellation scope and terminal outcome. Pi owns transcript execution; the upstream subagent package owns child jobs, retention and explicit result collection.
2. **Trigger:** a source decides when work is eligible. Manual invocation and cron create automation runs; timers and condition checks produce chat check-ins. Source adapters own eligibility, validation and recurrence. They do not own model execution.
3. **Durable acceptance:** a stable occurrence ID plus immutable payload is accepted into the destination queue transactionally with its receipt. Deferred waits already do this. Retry acceptance, never silently replay a possibly dispatched model operation.
4. **Lifecycle admission:** `LifecycleGate` decides whether work may enter and accounts for admitted work until it settles. Stopping or draining must include checks, queue acceptance and background runtime release.
5. **Observation:** revisioned app resources describe state; observers cannot decide whether work executes. Subagent completion remains explicit collection rather than starting a model turn for every child.

These are conceptual boundaries, not a proposal for five new interfaces or tables. Existing implementations already supply most of them.

## Distinctions to preserve

- A cron automation creates a fresh independent chat. Missed ticks are skipped; interrupted runs become failed. This is different from a deferred return to an existing conversation.
- A condition check runs bounded native code without a model and releases resources between ticks. Its terminal evidence is immutable and must survive acceptance retries.
- Notification review coalesces updates and limits automatic wake depth. Preserve its attributed custom messages and batching rather than converting every notification into a user message.
- A durable acceptance receipt guarantees deduplicated queue insertion, not exactly-once external side effects. Sending/uncertain entries require review after interruption.
- An interactive wait is a scoped suspension. Durable reminders are persisted schedules. A shared name is not sufficient reason to collapse their ownership.

## Future external event ingress

A webhook should be a thin authenticated adapter into durable acceptance, not a plugin-specific scheduler. Validate signature and bounded payload, deduplicate by source and event ID, persist the occurrence, then acknowledge acceptance. Map it explicitly to either a new automation run or a check-in destination. Keep external data attributed and untrusted. Define replay retention, cancellation, burst coalescing and retry policy before exposing an endpoint. This is proposed design only; no webhook endpoint is added by this audit.

## Staged implementation and checks

1. **Implemented: reduce scheduler reads.** Scheduling reads one lightweight eligible row; delivery loads the payload only after claiming it. `claimDue` still checks current status and deadline, preserving cancellation races and immutable completion ownership. This stage adds no cache or schema migration. Revert the selection method and scheduler call sites together to roll back.
2. **Implemented: isolate automation observers.** Keep execution independent of UI notification failure. Acceptance: a throwing subscriber cannot prevent the runner from executing or its terminal status from being saved; later subscribers still observe queued, running and terminal states. Tests cover runner success and failure. Reverting the publish guard and tests rolls back this isolated change.
3. **Implemented: bound head-of-line blocking.** Four active chat operations and three check slots are local scheduler policy, not user configuration. Each chat has one owner; pending work for busy chats remains unclaimed. New deadlines are admitted while older checks run, and capacity release pumps eligible work immediately. Controllers and task promises are registered before executor or observer callbacks. Cancellation aborts the matching controller; stop aborts all checks and awaits all admitted tasks; lifecycle pause prevents further claims. Acceptance: a blocked condition check does not delay another chat's due reminder, the check cap leaves delivery capacity, same-chat work stays serial, and cancellation/drain settle every admitted task. Record production due-to-claim and check duration separately before tuning caps.
4. **Unify event acceptance only when a second source needs the same contract.** Reuse the receipt/queue transaction semantics, with named source variants and source-owned payload validation. Acceptance: repeated occurrence delivery, restart before dispatch, and uncertain dispatch have explicit, tested outcomes.

Focused verification for stage 1: `deferred-waits.test.ts`, `deferred-wait-poll.test.ts`, and `deferred-wait-acceptance.test.ts` pass. They cover persisted delivery/restart, repeat cancellation, condition execution, and immutable deduplicated acceptance. Added a store test for deadline ordering, boundary eligibility, and exclusion of cancelled/claimed work. Full repository checks are owned by the coordinating agent. No app was launched. No millisecond speedup is claimed without a representative production trace.

Automation verification: `automation-tools.test.ts`, `automation-input.test.ts`, and `automation-store.test.ts` exercise observer isolation, revision checks, validated manual input and persistence. The observer tests are manager/store unit tests, not a claim of end-to-end model execution.

Concurrency limitation: the reserved delivery slot prevents checks from occupying all capacity; four slow ordinary deliveries can still occupy the finite pool. This bounds resource use deliberately. Per-chat serialization preserves ordering even when that chat has several due waits. No additional generic scheduler, worker pool dependency or persistence schema is introduced.
