# Investigating latency

Resolve the current instance and live PIDs from [the runtime manifest](runtime-registry.md) first.
Source, built scratch cores and the deployed slot are different baselines. Never launch, reload,
restart or rebuild the user's app merely to enable profiling; that requires specific permission.
Use [verification](verification.md) for credential-isolated scratch workflows.

For the source-backed scheduler findings and proposed orchestration boundaries, see the
[orchestration audit](orchestration-audit.md). Its future work is not implemented behavior.

## Bounded local diagnostics

The authenticated, origin-checked `GET /app/performance` endpoint returns process-local duration
summaries: count, retained count, min, median, p95 and max. Each series retains 128 durations; at most
128 series and 64 recent outlier/error records are retained. There is no disk writer or remote
telemetry. Normal operation retains recent detail only for errors or spans at least one second.
Samples do not contain prompts, messages, tool arguments/results, URLs, file paths or credentials.

`PROMI_PERFORMANCE=1` additionally retains fast recent spans, observes the native event-loop-delay
histogram and instruments per-extension hooks/tools through Pi's public `extensionsOverride` seam.
It is a launch-time choice, not permission to restart. Detailed tracing adds overhead and should be
off in routine use. Extension identifiers are the first 12 hex characters of SHA-256(extension.path),
not paths; compute the same hash from an already-authorized extension path when attributing a trace.
Hook and tool timings include awaited work. Promi also times the native factory and cleanup
callbacks it invokes directly. The aggregate callback timings exclude source discovery and do
not identify individual plugins.

Important series:

- `http.*`: response completion for primary/state reads, plus JSON serialization cost separately.
- `runtime.claim`, `runtime.queue`: native-target ownership and same-chat demand queue waits.
- `runtime.acquire`: cold/parked acquisition; model, resources, session parsing, agent construction,
  extension binding and model restore have separate series.
- `selection.acquire`: selection through publication, including rejected/superseded acquisitions.
- `reload.total` covers resource reload including connection reconciliation. `reload.queue` measures
  serialization, `reload.idle` the initial idle wait and `reload.paused` the attempted maintenance
  interval. A failure may retain the pause beyond the end of the attempt. `reload.resources` and
  `reload.rebind` measure catalogue refresh and binding work within that interval. Compare count
  deltas for `reload.owner.read` (selection checks) and `reload.owner.write` (configuration
  transactions attempted). Unchanged ordered selections skip the transaction.
- `mcp.handshake` includes host admission and the connection attempt. `mcp.publish` measures a
  publication batch including the wait. `plugin.factory` and `plugin.cleanup` cover native callbacks.
- `chat.preview` measures trajectory preparation and `chat.watch` opens a fresh observation.
- `plugin.*`: detailed-only per-extension startup, pre-agent/resource/tool hooks and tool execution.
- `message.accept`, `message.first-text`: runtime receipt to accepted user event and first visible
  text delta. Tools-only/failed turns produce no fabricated first-text sample; this is not browser paint.

HTTP replies carry random `X-Promi-Trace` IDs. A caller can supply a UUID in that header; other text
is replaced, not logged. Explicit protocol attachment accepts the renderer's random open ID, which
flows through asynchronous core acquisition spans. Shared acquisitions belong to the initiating
trace, with separate wait spans for later callers. Never subtract clocks across processes or devices.

## Renderer milestones

Development builds collect opening reports. Production requires the user's explicit per-device
opt-in: set `localStorage["promi-performance"] = "1"` in DevTools and reload; remove the key and
reload to stop. Do not change this setting or reload the user's page without consent.

The console helper returns only bounded diagnostics:

```js
window.promiChatOpenPerformance.clear()
window.promiChatOpenPerformance.pageTimings() // navigation, first paint/FCP, no URL
window.promiChatOpenPerformance.reports()
window.promiChatOpenPerformance.summary()     // optional "cached" / "uncached" filter
window.promiChatOpenPerformance.disconnects() // counts by channel or validation failure, no raw errors
window.promiChatOpenPerformance.mainThread()  // supported-browser long-task duration distribution
await window.promiChatOpenPerformance.core()  // authenticated summary, never the connection bearer
```

Opening reports retain 50 records, 32 pending opens, 100 remembered first-render identities and
100 User Timing measures. Pending opens expire on the next observation after 60 seconds. The
optional Long Tasks API retains 64 durations; browsers without it report no distribution, not zero
stall time. HMR disconnects the observer. The separate `promiPerformance` helper remains owned by
message-send diagnostics in development.

Separate page navigation/HTML paint, React mount, connection discovery, trajectory/body-read/
validation, first conversation commit, protocol connect, attach, hydration, composer availability and
secondary HTTP state. A conversation commit is not an actual display-paint timestamp. A renderer
`cached` open means it had a retained remote entry, not proof the core runtime was parked; core's
`[chat-open]` record reports `active`, `parked` or `cold`. Composer readiness is recorded when the
matching attached view is usable, never when only a read-only trajectory exists.

## Optional connection delays

When extension binding or message acceptance is slow, distinguish a slow optional MCP server from transcript or model latency. The maintained adapter patch starts connections only from the real session context and runs input-triggered maintenance without blocking ordinary input. Actual tool calls still await initialization and enforce live authorization. Do not make chat readiness depend on a reconnect, or bypass project-trust dialogs and ownership cleanup. The built-core unavailable-HTTP-server workflow verifies opening and own-message visibility while an optional server fails slowly; the ordinary MCP workflow separately verifies policy denial and successful calls.

## Reproduction and interpretation

`packages/core/test/chord-streaming.test.ts` checks that long histories still share a source
subscription and emit bounded token deltas. It does not time cold/parked opens, reconnects or browser
input. For throughput comparisons, use isolated scratch profiles and scripted replies. Use the
matching client and protocol for each build; never bypass `upgrade_required` to force a comparison.

When diagnosing chat switches, check that a newer selection can publish while an older chat's
admitted plugin hook still settles under its original owner. Same-chat acquisition must still wait
for its owner; synchronous plugin code can still block the shared Node event loop.
Do not bypass admission, cancel already-admitted work, disable plugins, cache authorization, or
invent a second transcript protocol to make a timing look better.

For a representative browser trace, obtain permission to activate the tested build on a sibling
instance and collect repeated cold/warm/direct-link/long-transcript/reconnect opens, typing and
scrolling while plugins are delayed. Keep device/browser/build, sample count, distributions and
outliers with the evidence. Synthetic plugin waits and scripted model replies are not live-device
acceptance.

For a provider-free breakdown of growing assistant-item projection, Unicode normalization, byte
measurement and Chord publication, see [streaming publication cost](stream-publication-benchmark.md).
