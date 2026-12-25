import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NativeConnections, ServerRefreshes, type NativeConnectionsOptions } from "../src/core/system/mcp/connections.js";

describe("per-server MCP catalogue refreshes", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  const refreshes = () => { const runs: string[] = []; return { runs, queue: new ServerRefreshes(server => runs.push(server), { delayMs: 2_000, windowMs: 300_000, limit: 3 }) }; };

  it("coalesces announcements and refreshes only the announcing server", () => {
    const { runs, queue } = refreshes();
    queue.schedule("a"); queue.schedule("a"); queue.schedule("a");
    vi.advanceTimersByTime(1_999);
    expect(runs).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(runs).toEqual(["a"]);
  });

  it("refreshes a server that exhausted its budget once its window reopens, without delaying others", () => {
    const { runs, queue } = refreshes();
    for (let i = 0; i < 3; i++) { queue.schedule("a"); vi.advanceTimersByTime(2_000); }
    expect(runs).toEqual(["a", "a", "a"]);
    queue.schedule("a");
    queue.schedule("b");
    vi.advanceTimersByTime(2_000);
    expect(runs).toEqual(["a", "a", "a", "b"]);
    // The first refresh ran at 2 s, so the window reopens at 302 s.
    vi.advanceTimersByTime(302_000 - 8_000 - 1);
    expect(runs.filter(server => server === "a")).toHaveLength(3);
    vi.advanceTimersByTime(1);
    expect(runs.filter(server => server === "a")).toHaveLength(4);
  });

  it("cancels pending refreshes but keeps each server's budget", () => {
    const { runs, queue } = refreshes();
    for (let i = 0; i < 3; i++) { queue.schedule("a"); vi.advanceTimersByTime(2_000); }
    queue.schedule("a"); queue.schedule("b"); queue.cancelAll();
    vi.advanceTimersByTime(2_000);
    expect(runs).toEqual(["a", "a", "a"]);
    // Rescheduling after a cancel (as reopening every connection does) still waits for the window.
    queue.schedule("a");
    vi.advanceTimersByTime(2_000);
    expect(runs).toEqual(["a", "a", "a"]);
    vi.advanceTimersByTime(300_000);
    expect(runs).toEqual(["a", "a", "a", "a"]);
  });
});

describe("MCP connections as a core owner", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it("reloads without any plugin source and skips empty publish on clear", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let changes = 0;
    let publishes = 0;
    const subject = new NativeConnections({ publish: async (work: () => void) => { publishes++; work(); }, changed: () => { changes++; }, enabled: () => true } as unknown as NativeConnectionsOptions);
    // This unit has no real paths, so opening fails after the old generation was cleared.
    await expect(subject.reload()).rejects.toThrow("Could not reload MCP connections");
    expect(changes).toBe(1);
    expect(publishes).toBe(0);
    await subject.close();
  });
});
