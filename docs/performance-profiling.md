# Performance profiling

Promi has two related sets of timing probes:

- **Chat opening** measures startup, connection discovery, trajectory loading, runtime acquisition,
  state hydration, and the first rendered conversation.
- **Message sending** follows a submitted message from the composer through prompt acceptance,
  WebSocket delivery, state replication, React commit, paint, and composer readiness.

The probes identify where time was spent. They do not make a slow path faster.

See [local performance diagnostics](development/performance.md) for the bounded core/renderer
summary helpers, trace correlation, plugin attribution, scratch benchmarks and safe activation rules.
Never launch or restart the user's app merely to profile it without specific permission.

## When to use it

Use the profiler when you can reproduce one of these symptoms:

- the composer remains disabled after sending;
- the user message takes a noticeable time to appear;
- the interface freezes around a send;
- a conversation remains on its opening state for too long;
- opening time differs sharply between small and large conversations.

Start with the development renderer alone. Enable core profiling when the renderer report points to
prompt acceptance or transport, when chat opening is slow before React receives a snapshot, or when
you need timestamps from both processes.

Do not leave verbose core profiling enabled during routine use. It writes additional operation and large-frame diagnostics. Restart without `PROMI_PERFORMANCE=1` after collecting the
trace you need.

## Enable profiling

### Renderer

Renderer profiling is automatically active in development builds. No flag is required on an
already-running development target; do not start one without the user's launch approval. Production renderer bundles do not collect message-send reports or expose the
browser helper described below.

Production renderers can report chat opening. In the browser console, run
`localStorage.setItem("promi-performance", "1")` and reload; remove the key to stop. The
`[chat-bootstrap]` and `[chat-open]` lines are logged at the console's Verbose level, and matching
`promi:` measures appear in the DevTools Performance panel.

### Core

Prefix the launch command with `PROMI_PERFORMANCE=1` to log every instrumented core operation:

Set `PROMI_PERFORMANCE=1` only for a separately authorized launch, or in a credential-isolated
scratch E2E fixture. It enables bounded fast traces, event-loop histograms and per-extension hook/tool
timings in addition to the existing diagnostic lines.

The same prefix works with the other development and production launch commands. The value is read
by the core process, so restart the launcher after adding or removing it.

Even without the flag, the core reports a message submission or a chat open that takes at least
five seconds. The flag records fast operations too and adds outbound
large-frame timing.

## Collect a message-send trace

1. Open the renderer's developer tools.
2. In the Console, enable the **Verbose** log level so `console.debug` entries are visible.
3. Optionally clear earlier reports:

   ```js
   window.promiPerformance.clear()
   ```

4. Reproduce the delay once. Avoid sending another message in the same conversation until the first
   trace finishes.
5. Find the `[message-send]` JSON line, or inspect the latest structured report:

   ```js
   window.promiPerformance.latestMessageSend()
   ```

6. To compare several sends:

   ```js
   window.promiPerformance.messageSends()
   ```

The helper retains the latest 20 completed reports. An unfinished report is discarded after 60
seconds. Commands that do not add a user transcript item may therefore produce no completed report.

The browser Performance panel also shows `promi:message-send:<session-id>` user-timing measures.

### Interpreting the fields

| Field | What it isolates |
| --- | --- |
| `composerToHandlerMs` | Delay between the composer callback and the app send handler. A large value usually means the renderer main thread was blocked. |
| `handlerToRemoteSubmitMs` | Synchronous work in the app before the request was handed to the remote session or HTTP client. |
| `remoteSubmitToResolvedMs` | Time until the submission call resolved. Compare this with the core's `[message-submit]` entry. |
| `remoteSubmitToFirstSocketFrameMs` | Time until any protocol response reached the renderer. |
| `remoteSubmitToProtocolStateMs` | Time until the validated Chord replica contains the new user message. |
| `protocolStateToRenderDispatchMs` | Time before the state was dispatched to React. Content-only streaming updates are batched for up to 50 ms; new messages, phase/completion, attachment, and queued-work changes dispatch immediately. This does not measure React commit or paint. |
| `renderDispatchToReactCommitMs` | React scheduling and rendering time for the updated transcript. |
| `reactCommitToPaintMs` | Time from commit through two animation frames, used as an approximation of visible paint. |
| `submitToComposerReadyMs` | Total time until the composer was no longer submission-disabled. |
| `maxHeartbeatGapMs` | Largest gap in a 50 ms renderer heartbeat during the trace. A large gap is evidence of main-thread blocking. |
| `firstSocketFrameBytes`, `firstSocketFrameHandlingMs` | Size and handling cost of the first received frame. |
| `socketFramesBeforeUser`, `firstSocketFrameKind` | Whether unrelated protocol traffic arrived before the user item. |

The pending-state fields (`remoteSubmitToPendingCommitMs`, `pendingCommitToMicrotaskMs`,
`pendingCommitToTimeoutMs`, and the animation-frame fields) help distinguish network delay from a
renderer event loop that could not promptly commit or paint.

If a large protocol frame was observed during an active trace, its decoder cost can be measured again
without another request:

```js
window.promiPerformance.benchmarkLatestLargeFrame()
```

Run this after reproducing the problem, not during it: the benchmark itself performs synchronous work
on the renderer thread.

## Check core diagnostics

Core entries are JSON prefixed by a searchable label:

- `[message-submit]` covers model availability and prompt acceptance.
- `[protocol-frame-send]` covers outgoing frames larger than 100 KB. Chord updates are opaque here; this is not a per-user-message event.
- `[chat-open]` covers runtime acquisition and, for a cold runtime, its creation phases.

For browser development, these lines appear in the launcher's terminal. Electron development also
copies output to `/tmp/prom-electron.log` and the active profile's `logs/main.log`. The default
profiles are `~/.promi-dev` for development and `~/.promi` for production.

For example:

```bash
rg '\[(message-submit|protocol-frame-send|chat-open)\]' /tmp/prom-electron.log
```

The core message-submit breakdown covers ordinary Chord submissions and HTTP image submissions.
Messages that interrupt active tool work use steering, so use the renderer trace and surrounding
core diagnostics for those cases.

A `[message-submit]` entry contains:

- `ensureModelMs`: model selection and availability work;
- `promptPreflightMs`: time from calling the prompt API until the user `message_start` event;
- `totalToUserEventMs`: total time from receipt by the runtime to that event;
- `outcome`: whether the prompt was accepted or rejected.

A `[protocol-frame-send]` entry contains `sendMs` and `bytes`. A large `sendMs` points to WebSocket
backpressure or delivery work after prompt acceptance rather than model setup.

Epoch timestamps are descriptive only; do not subtract renderer and core clocks, especially on
different devices. Use each process's monotonic phase durations. Chat attachment has a random open
ID propagated into core spans; HTTP reads return `X-Promi-Trace`. `remoteSubmitToProtocolStateMs`
measures the client-side interval through validated replication. Do not infer a particular user
message from an opaque Chord operation frame.

## Check chat-opening traces

Development renderer logs, and production renderer logs after the opt-in above, use two labels:

- `[chat-bootstrap]` records React mount, connection, app-state, protocol-connect, trajectory, and
  first-conversation-render milestones.
- `[chat-open]` records disposal, runtime acquisition and folding, snapshot reading, first render,
  transcript item count, and rendered group count.

The bounded `window.promiChatOpenPerformance` helper adds distributions, page-paint timings,
attach versus hydration durations, composer readiness and supported-browser long-task durations.
See the [diagnostic guide](development/performance.md) for retention limits and safe collection.

The core's `[chat-open]` entry reports whether the runtime was `active`, `parked`, or `cold`. Cold
opens include phase timings such as model-runtime creation, resource reload, session open, extension
binding, and model restoration.

Use the boundary between the two reports to narrow the problem:

- high core runtime or trajectory time means the renderer is waiting on server-side work;
- low core time but high `acquireAndFoldMs` or `snapshotReadMs` points to protocol hydration;
- low snapshot time but high `firstRenderMs` points to React rendering, Markdown work, layout, or
  paint;
- a large conversation that freezes before a bounded trajectory response may require direct
  investigation of synchronous JSONL reading rather than more renderer instrumentation.

The trajectory phase includes the response `bytes` and the core's `Server-Timing` value
(`trajectory;dur=...`), which covers reading and validating the bounded transcript window. Every
open validates that window and the replicated chat snapshot against the protocol schemas in both
processes, so a slow validator shows up as high trajectory, `acquireAndFoldMs`, and core times
together. The browser cannot compile TypeBox schemas under its content security policy and uses
TypeBox's dynamic checker. `packages/protocol/src/json-contract.test.ts` keeps a 160-item,
tool-heavy snapshot within a time budget so a regression in that path fails `pnpm test:full`.

The interim JSONL fix and the planned evaluation of Pi AgentHarness with SQLite are tracked under
**Session storage and Pi AgentHarness migration** in [`things-to-improve.md`](../things-to-improve.md).

## Record a useful result

Keep the raw JSON lines and note:

- the exact launch command and whether `PROMI_PERFORMANCE=1` was set;
- development or production mode and browser or Electron surface;
- whether the runtime was active, parked, or cold;
- approximate conversation size and whether images or slash commands were involved;
- one slow trace and, when possible, one normal trace from the same build.

Compare phase timings rather than only the total. A total duration confirms the symptom; the phase
boundary identifies where to investigate next.
