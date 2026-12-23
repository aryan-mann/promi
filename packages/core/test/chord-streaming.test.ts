import { performance } from "node:perf_hooks";
import { replicatedState } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { describe, expect, it } from "vitest";
import { AttachmentState, ChordStateMirror } from "../src/core/transport/chord-state.js";

describe("shared streaming delta cost", () => {
  it("shares one source subscription across views and emits bounded token deltas for a long history", () => {
    // Algorithm microbenchmark, not an end-to-end latency claim. No machine-specific time gate.
    const rows = Array.from({ length: 10_000 }, (_, id) => ({ id, text: "history ".repeat(32) }));
    const source = replicatedState({ rows });
    let subscriptions = 0;
    let unsubscriptions = 0;
    const errors: unknown[] = [];
    const mirror = new ChordStateMirror({
      get value() { return source.value; },
      subscribe(listener) {
        subscriptions++;
        const stop = source.subscribe(listener);
        return () => { unsubscriptions++; stop(); };
      },
    }, (error) => errors.push(error));
    const views = Array.from({ length: 3 }, () => new AttachmentState(mirror));
    const stable = mirror.value.rows[0];
    const durations: number[] = [];
    let snapshots = 0;
    let deltas = 0;
    let maximumDeltaBytes = 0;
    const stop = mirror.events((event) => {
      if (event.type !== "ops") snapshots++;
      else {
        deltas++;
        maximumDeltaBytes = Math.max(maximumDeltaBytes, Buffer.byteLength(JSON.stringify(event.ops)));
      }
    });
    try {
      for (let token = 0; token < 100; token++) {
        const start = performance.now();
        source.change(BACKGROUND_CONTEXT, (draft) => { draft.rows[rows.length - 1]!.text += "🙂"; });
        durations.push(performance.now() - start);
        for (const view of views) expect(view.value).toBe(mirror.value);
        expect(mirror.value.rows[0]).toBe(stable);
      }
      expect(subscriptions).toBe(1);
      expect(snapshots).toBe(1);
      expect(deltas).toBe(100);
      expect(maximumDeltaBytes).toBeLessThan(1024);
      expect(errors).toEqual([]);
      durations.sort((a, b) => a - b);
      console.info("[chord-streaming-microbenchmark]", JSON.stringify({
        historyRows: rows.length, views: views.length, tokens: durations.length,
        snapshotBytes: Buffer.byteLength(JSON.stringify(mirror.value)), maximumDeltaBytes,
        p50Milliseconds: durations[49], p95Milliseconds: durations[94],
      }));
    } finally {
      stop();
      for (const view of views) view.close();
      mirror.close();
    }
    expect(unsubscriptions).toBe(1);
  });
});
