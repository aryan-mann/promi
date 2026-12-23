# Streaming publication cost

This records a historical, provider-free benchmark; the benchmark runner is not in the current
checkout. Current regression coverage is in `packages/core/test/chord-streaming.test.ts`.
The original benchmark timed assistant publication without starting Promi or calling a provider.

It invoked the real `visibleTranscriptItem`, `wellFormedProjection`, `transcriptItemBytes`,
`replicatedState.change`, and `ChordStateMirror`. Each scenario had 159 unchanged history items,
one growing assistant item, 64/1,024/4,096 chunks, one warmup response, and three measured responses.
An optional preceding tool call contributes a fixed 64 KiB argument string to every projection.
ASCII chunks are 64 bytes; escaped code with Unicode is 66 UTF-8 bytes per chunk. The output records
actual text bytes, per-phase mean and p95 microseconds, sample count, and Node/platform information.

This was a warmed synchronous microbenchmark, not a browser or end-to-end latency measurement.
It excludes provider work, Pi event dispatch, the runtime's transcript-window scan/eviction,
transport encoding and socket delivery, client validation, React, layout, and paint. The mirror has
one subscriber that consumes no payload. CPU scheduling and GC can affect the measurements;
there was intentionally no wall-clock pass/fail threshold.

## Recorded baseline

Local run on 2026-11-06, Node v24.19.0, macOS arm64. Numbers are mean microseconds per delta over
the whole growing response, not cost at the final size. Rounded values are suitable for comparing
stages, not for claiming precise savings on users' devices.

| Final text | Preceding tool argument | Projection | Unicode normalization | JSON byte measurement | State + mirror |
| --- | ---: | ---: | ---: | ---: | ---: |
| 64 KiB ASCII | 0 | 1.6 | 0.8 | 18.0 | 14.4 |
| 256 KiB ASCII | 0 | 1.5 | 0.8 | 72.7 | 15.0 |
| 64 KiB ASCII | 64 KiB | 38.9 | 0.9 | 45.3 | 32.1 |
| 256 KiB ASCII | 64 KiB | 44.2 | 1.0 | 116.7 | 36.7 |
| 66 KiB Unicode/code | 0 | 1.6 | 15.2 | 50.2 | 14.4 |
| 264 KiB Unicode/code | 0 | 1.6 | 65.2 | 186.4 | 18.3 |
| 66 KiB Unicode/code | 64 KiB | 48.6 | 16.7 | 127.0 | 33.1 |
| 264 KiB Unicode/code | 64 KiB | 44.4 | 64.8 | 272.8 | 36.8 |

The largest Unicode/tool scenario averages about 0.42 ms per delta across these stages, or about
1.72 CPU seconds over 4,096 synchronous chunks. A 64 KiB plain ASCII response averages about
0.035 ms per delta. Actual network streaming spreads those costs over time; this does not establish
that streaming is visibly slow. The strongest measured cost is repeatedly serializing the growing
item solely to enforce its byte budget. Unicode normalization becomes material for non-ASCII text.

## Next optimization boundary

Do not introduce a second streaming protocol or a broad cache based on these numbers. If live
profiles establish meaningful CPU pressure, first investigate updating only the changed assistant
content block and its byte contribution, retaining the existing transcript state and Chord channel.
Before implementing that optimization, its acceptance checks must cover:

- Pi's delta events are append-only updates within a block, but the authoritative `*_end` can replace
  content; starts, ends, errors, usage changes and completion still require reconciliation.
- Providers can mutate tool arguments in place. Object identity alone cannot prove an unchanged
  payload, and tool-call deltas require JSON projection through the existing contract.
- Lone surrogates can become a valid pair across chunk boundaries. Normalization and byte accounting
  must match a full projection, including escaped JSON, Unicode, and reserved transcript IDs.
- Hidden tool activity changes projected content indexes. Native indexes cannot be used blindly.
- Exact byte limits, eviction, final state, aborts and reconnect snapshots must remain unchanged.

Until those invariants have a smaller proven implementation, reducing measured frontend delays and
scheduler head-of-line blocking is the better tradeoff.
