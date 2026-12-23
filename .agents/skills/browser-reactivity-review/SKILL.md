---
name: browser-reactivity-review
description: Reviews browser and frontend code for main-thread responsiveness, interaction latency, frame-budget risk, and unnecessary rendering or computation. Use when reviewing UI code that handles input, scrolling, animation, live data, large lists, expensive layout, or CPU-heavy work, and when diagnosing jank, poor INP, dropped frames, or delayed feedback.
---

# Browser Reactivity Review

Review frontend work for one primary invariant: **the main thread must remain available for the
interaction and frame the user needs now**.

Use this checklist to find scheduling and rendering risks, not to demand speculative optimization.
Prefer measured evidence, a clear user-visible consequence, and the smallest fix that preserves
correctness.

## Start with the user-visible path

- Name the interaction being protected: typing, clicking, dragging, scrolling, navigating, or
  animating.
- Trace the complete path from event to next paint, including JavaScript, framework work, DOM
  mutation, style calculation, layout, paint, and compositing.
- Identify which work must finish before feedback appears and which work can happen later.
- Check representative low-end hardware and 120 Hz displays when the product requires them. At
  60 Hz a frame is 16.6 ms, with roughly 10 ms often available after browser overhead; 120 Hz cuts
  that budget roughly in half.
- Treat tasks over 50 ms as long-task warnings, but do not mistake that threshold for a safe frame
  budget. Smaller repeated tasks can still cause jank.
- When possible, support a finding with a browser performance trace, INP breakdown, long-task data,
  frame timing, or a reproducible interaction. Follow the repository's rules before launching an
  app or adding browser tests.

## Main-thread checklist

### 1. Split work that runs too long

- [ ] Does one event handler, render pass, parser, loop, or callback monopolize the main thread?
- [ ] Can iterative work be divided into bounded chunks with a yield between them?
- [ ] For frame-sensitive work, is the chunk limited by elapsed time rather than an arbitrary item
      count?
- [ ] Is the continuation mechanism appropriate?
  - `requestAnimationFrame` for work synchronized with visual frames.
  - `scheduler.yield()` where supported when continuation priority matters.
  - `MessageChannel` or a compatible scheduler for controlled task yielding.
  - `setTimeout` only when its clamping and queue position are acceptable.
- [ ] Are chunks large enough that scheduling overhead does not dominate?
- [ ] Is atomic synchronous work that cannot yield, such as a large `JSON.parse`, recognized as an
      off-main-thread or input-size problem instead of being described as splittable?

Remember: splitting usually improves **responsiveness**, not throughput. It can increase total
wall-clock time while making the interface feel much faster.

### 2. Batch work that happens too often

- [ ] Are high-frequency `input`, `scroll`, `resize`, pointer, stream, or subscription events doing
      expensive work for every notification?
- [ ] Should the work be debounced when only the settled result matters?
- [ ] Should it be throttled when periodic intermediate results matter?
- [ ] Are visual updates coalesced to at most once per animation frame?
- [ ] Are DOM insertions, state updates, analytics events, or network writes grouped so fixed setup
      cost is paid once per batch?
- [ ] If data arrives faster than it can be processed, is backpressure handled explicitly rather
      than allowing latency and memory use to grow without bound?

Remember: batching improves **throughput**. Splitting and batching are complementary; together they
shape work into chunks that are neither too large nor too frequent.

### 3. Prioritize what the user needs now

- [ ] Can background work delay direct feedback for a click, keypress, drag, or navigation?
- [ ] Can queued work change priority when the user reveals or selects its result?
- [ ] Are urgent jobs allowed ahead of speculative or off-screen work?
- [ ] Does the priority design prevent lower-priority work from starving forever?
- [ ] Is stale queued work cancelled when its result is no longer relevant?

Prefer an **idle-until-urgent** design: make progress when capacity exists, then promote the exact
result the user asks for.

### 4. Defer work that is not needed yet

- [ ] Does initial load execute code that the current route or screen does not need?
- [ ] Can code, data, component initialization, or rendering be loaded lazily?
- [ ] Are large lists or feeds virtualized, or represented by lightweight placeholders until they
      approach the viewport?
- [ ] Can `IntersectionObserver` start and stop work near visibility boundaries?
- [ ] Do off-screen carousels, charts, timers, media, canvases, and animations stop consuming CPU?
- [ ] Does deferred rendering preserve geometry and scroll position without large layout shifts?
- [ ] If using `content-visibility`, has behavior been verified in the supported browser matrix
      instead of assumed from the property alone?

## Rendering-pipeline checklist

### 5. Keep suitable animation on the compositor

- [ ] Can movement use `transform` instead of `top`, `left`, or other layout-affecting properties?
- [ ] Can resizing effects use `transform: scale()` instead of animating `width` or `height`?
- [ ] Can fades use `opacity` rather than repaint-heavy alternatives?
- [ ] When layout genuinely changes, can FLIP be used?
  1. **First:** measure the old position.
  2. **Last:** apply the layout change once and measure the new position.
  3. **Invert:** transform the element so it appears to remain in the old position.
  4. **Play:** animate the transform back to its real position.
- [ ] Is `will-change` limited to elements that are about to animate, rather than permanently
      creating excessive layers and memory pressure?
- [ ] Has compositing been verified? `transform` and `opacity` make compositor animation possible,
      but do not guarantee promotion or eliminate every paint cost.

### 6. Prevent forced synchronous layout

- [ ] Are layout reads such as `getBoundingClientRect()`, `offsetWidth`, and `scrollHeight`
      interleaved with style or DOM writes inside a loop?
- [ ] Can all required measurements be gathered first and all writes applied afterward?
- [ ] Does one component's write invalidate layout immediately before another component measures?
- [ ] Are repeated measurements cached only for as long as their invalidation rules make them safe?
- [ ] Does a large DOM make style, layout, or paint expensive even when JavaScript itself is fast?

## Move or remove work

### 7. Send appropriate computation to a worker

- [ ] Is there CPU-heavy, DOM-independent work such as parsing, image processing, search, encoding,
      or numerical computation?
- [ ] Is the computation large enough to outweigh worker startup and message overhead?
- [ ] Is the worker boundary explicit: compute elsewhere, then send only the result needed for the
      UI back to the main thread?
- [ ] Are large `ArrayBuffer` values transferred rather than repeatedly copied when ownership can
      safely move?
- [ ] Is result delivery incremental only when the extra messages are useful and affordable?
- [ ] Can obsolete worker jobs be cancelled or ignored safely?

Workers cannot access the DOM. Do not recommend one for work whose cost is primarily style,
layout, paint, or excessive DOM creation.

### 8. Eliminate work before optimizing it

- [ ] **Drop:** for transient streams, can old entries be discarded when staying current matters
      more than showing every item?
- [ ] **Merge:** when only the latest state matters, can queued updates collapse into one final
      value?
- [ ] **Skip:** can repeated pure computation reuse a memoized result?
- [ ] Can duplicate subscriptions, renders, requests, measurements, or state transitions be removed?
- [ ] Can stale in-flight work be aborted when navigation or newer input makes the result useless?
- [ ] Is the cache or memoization cheaper and simpler than recomputation, including invalidation and
      memory costs?

Ask in this order:

1. Does this work need to happen at all?
2. Does it need to happen now?
3. Does it need to happen on the main thread?
4. If yes, can it be split, batched, and prioritized?

## Framework and correctness checks

- [ ] Does one rapidly changing state value cause a large component subtree to re-render?
- [ ] Are selectors, subscriptions, and component boundaries narrow enough to isolate hot updates?
- [ ] Are keys stable so list updates do not recreate unaffected DOM?
- [ ] Is expensive derived data recalculated only when its true inputs change?
- [ ] Does the proposed optimization preserve input semantics, focus, selection, scroll position,
      accessibility, reduced-motion preferences, and intermediate states users rely on?
- [ ] Does lazy or out-of-order work guard against stale results overwriting newer state?
- [ ] Is added scheduler, worker, cache, or virtualization complexity justified by measured impact?

## Reporting findings

Order findings by user impact. For each finding, provide:

1. `file:line` or the smallest precise code location.
2. The affected interaction and visible symptom.
3. The main-thread or rendering mechanism causing it.
4. The smallest safe fix.
5. Evidence already available and, when evidence is missing, the exact measurement that would
   confirm or reject the concern.

Distinguish:

- **Confirmed issue:** demonstrated by code semantics, a trace, metrics, or reproduction.
- **Likely risk:** strong mechanism and realistic hot path, but not yet measured.
- **Measurement request:** plausible concern without enough evidence to recommend a change.

Do not report generic advice such as “use a worker,” “memoize this,” or “add `will-change`” without
showing why it fits the actual workload and what trade-off it introduces.

## Conceptual source

This checklist is based on the scheduling model and techniques described in
[The Browser's Main Thread Is Expensive](https://kciter.so/posts/the-expensive-main-thread/en/) by
Sunhyoup Lee, expanded into a reusable code-review workflow.
