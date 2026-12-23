import { afterEach, describe, expect, it, vi } from "vitest";

import {
  CHAT_OPEN_PROFILE_LIMITS,
  chatBootstrapTiming,
  chatOpenProfilingEnabled,
  createChatOpenProfiler,
} from "./chat-open-profiler.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function fixture(enabled = true) {
  let now = 0;
  const log = vi.fn();
  const measure = vi.fn(performance.measure.bind(performance));
  const clearMeasures = vi.fn(performance.clearMeasures.bind(performance));
  const getEntriesByType = vi.fn(performance.getEntriesByType.bind(performance));
  const profiler = createChatOpenProfiler({
    enabled, log,
    clock: { now: () => now, timeOrigin: 1_000, measure, clearMeasures, getEntriesByType },
  });
  cleanups.push(profiler.helper.clear);
  return { ...profiler, log, measure, clearMeasures, getEntriesByType, advance: (ms: number) => { now += ms; } };
}

function complete(p: ReturnType<typeof fixture>, sessionId: string, cached?: boolean) {
  const profile = p.beginChatOpen(sessionId, { cached });
  p.awaitFirstChatRender(profile);
  p.advance(10);
  p.markFirstChatRender(sessionId, 42, 7);
  return profile;
}

describe("chat open profiling", () => {
  it("separates workspace and chat losses without retaining transport error text", () => {
    const p = fixture(), off = fixture(false);
    for (const target of [p, off]) {
      target.markDisconnect("workspace");
      target.markDisconnect("chat", "Invalid conversation state");
      target.markDisconnect("chat", "Conversation presentation unavailable");
      target.markDisconnect("chat", "private transport details");
    }
    const empty = { workspace: 0, chat: 0, invalidState: 0, presentation: 0 };
    expect(off.helper.disconnects()).toEqual(empty);
    expect(p.helper.disconnects()).toEqual({ workspace: 1, chat: 1, invalidState: 1, presentation: 1 });
    expect(p.helper.reports()).toEqual([]);
    expect(p.log).not.toHaveBeenCalled();
    p.helper.clear();
    expect(p.helper.disconnects()).toEqual(empty);
  });

  it("keeps bounded precision and only safe bootstrap details", () => {
    expect(chatBootstrapTiming("trajectory", 12.345, {
      sessionId: "chat-1", items: 42, bytes: 100,
      prompt: "private", token: "secret", serverTiming: "arbitrary header text",
    })).toEqual({
      phase: "trajectory", durationMs: 12.3,
      details: { sessionId: "chat-1", items: 42, bytes: 100 },
    });
  });

  it("reports in development, and in production only with explicit opt-in", () => {
    const storage = (value: string | null) => ({ getItem: () => value });
    expect(chatOpenProfilingEnabled(true, undefined)).toBe(true);
    expect(chatOpenProfilingEnabled(false, undefined)).toBe(false);
    expect(chatOpenProfilingEnabled(false, storage(null))).toBe(false);
    expect(chatOpenProfilingEnabled(false, storage("true"))).toBe(false);
    expect(chatOpenProfilingEnabled(false, storage("1"))).toBe(true);
    expect(chatOpenProfilingEnabled(false, { getItem: () => { throw new Error("blocked"); } })).toBe(false);
  });

  it("does not collect entries or pending profiles when disabled", () => {
    const p = fixture(false);
    const profile = complete(p, "disabled");
    p.markChatOpenPhase(profile, "dispose", 2);
    p.markChatOpenComposerReady(profile);
    p.markRendererMounted();
    p.markBootstrapConversationRender("disabled", 42);
    expect(p.helper.status()).toEqual({ enabled: false, pending: 0, bootstrapSessions: 0, reports: 0, measures: 0 });
    expect(p.measure).not.toHaveBeenCalled();
    expect(p.getEntriesByType).not.toHaveBeenCalled();
    expect(p.log).not.toHaveBeenCalled();
  });

  it("correlates opens and accepts a zero-time snapshot-ready milestone", () => {
    const p = fixture();
    const profile = p.beginChatOpen("chat", { cached: true });
    p.markChatOpenPhase(profile, "dispose", 1.234);
    p.markChatOpenPhase(profile, "attach", 3.141);
    p.markChatOpenPhase(profile, "hydrate", 2.718);
    p.awaitFirstChatRender(profile);
    p.advance(8);
    p.markChatOpenComposerReady(profile);
    p.advance(2);
    p.markFirstChatRender("chat", 42, 7);
    expect(p.helper.latestChatOpen()).toMatchObject({
      id: profile.id, cache: "cached", sessionId: "chat", startedAtEpochMs: 1_000,
      disposeMs: 1.2, attachMs: 3.1, hydrateMs: 2.7, firstRenderMs: 10, totalMs: 10, composerReadyMs: 8,
    });
    p.markFirstChatRender("chat", 42, 7);
    expect(p.helper.reports()).toHaveLength(1);
  });

  it("does not let stale abandon or ready callbacks delete or resurrect a replacement", () => {
    const p = fixture();
    const old = p.beginChatOpen("same");
    p.awaitFirstChatRender(old);
    const replacement = p.beginChatOpen("same", { cached: false });
    p.abandonChatOpen(old);
    p.awaitFirstChatRender(old);
    p.markChatOpenPhase(old, "dispose", 999);
    p.markFirstChatRender("same", 1, 1);
    expect(p.helper.reports()).toHaveLength(0);
    p.awaitFirstChatRender(replacement);
    p.markFirstChatRender("same", 1, 1);
    expect(p.helper.latestChatOpen()).toMatchObject({ id: replacement.id, cache: "uncached" });
    expect(p.helper.latestChatOpen()?.disposeMs).toBeUndefined();
  });

  it("caps profiles from begin, evicts oldest, and lazily expires unfinished opens", () => {
    const p = fixture();
    const oldest = p.beginChatOpen("oldest");
    for (let i = 0; i < CHAT_OPEN_PROFILE_LIMITS.pending; i++) p.beginChatOpen(`pending-${i}`);
    expect(p.helper.status().pending).toBe(CHAT_OPEN_PROFILE_LIMITS.pending);
    p.awaitFirstChatRender(oldest);
    p.markFirstChatRender("oldest", 1, 1);
    expect(p.helper.reports()).toHaveLength(0);
    p.advance(60_000);
    expect(p.helper.status().pending).toBe(0);
    p.awaitFirstChatRender(oldest);
    expect(p.helper.status().pending).toBe(0);
    expect(p.measure).not.toHaveBeenCalled();
  });

  it("bounds bootstrap identity memory, reports, and only its own User Timing entries", () => {
    const p = fixture();
    const external = "promi:unrelated-test-measure";
    performance.measure(external, { start: 0, end: 1 });
    cleanups.push(() => performance.clearMeasures(external));
    for (let i = 0; i < 150; i++) p.markBootstrapConversationRender(`bootstrap-${i}`, i);
    expect(p.helper.status()).toMatchObject({ bootstrapSessions: 100, reports: 50, measures: 100 });
    p.markBootstrapConversationRender("bootstrap-149", 149);
    expect(p.measure).toHaveBeenCalledTimes(150);
    // An evicted identity is eligible again; this is intentionally bounded deduplication.
    p.markBootstrapConversationRender("bootstrap-0", 0);
    expect(p.measure).toHaveBeenCalledTimes(151);
    p.helper.close();
    expect(p.helper.status()).toMatchObject({ pending: 0, bootstrapSessions: 0, reports: 0, measures: 0 });
    expect(performance.getEntriesByName(external)).toHaveLength(1);
    expect(p.clearMeasures.mock.calls.every(([name]) => name !== undefined && name !== external)).toBe(true);
  });

  it("keeps the latest 50 structured reports and calculates filtered distributions on demand", () => {
    const p = fixture();
    const first = complete(p, "first");
    for (let i = 0; i < 51; i++) complete(p, `chat-${i}`, i % 2 === 0);
    const reports = p.helper.reports();
    expect(reports).toHaveLength(50);
    expect(reports[0]).toMatchObject({ sessionId: "chat-1" });
    p.markChatOpenComposerReady(first);
    expect(p.helper.reports()).toEqual(reports);
    expect(p.helper.summary("cached")).toMatchObject({
      retainedOpens: 25,
      timings: { totalMs: { count: 25, minMs: 10, medianMs: 10, p95Ms: 10, maxMs: 10 } },
    });
    const latest = p.helper.latestChatOpen();
    if (!latest) throw new Error("Expected completed open");
    latest.sessionId = "changed-by-console";
    expect(p.helper.latestChatOpen()?.sessionId).toBe("chat-50");
  });

  it("can add composer readiness after render without changing another open", () => {
    const p = fixture();
    const first = complete(p, "same");
    const next = p.beginChatOpen("same");
    p.advance(5);
    p.markChatOpenComposerReady(first);
    p.advance(5);
    p.markChatOpenComposerReady(first);
    expect(p.helper.latestChatOpen()?.composerReadyMs).toBe(15);
    expect(next.composerReadyAt).toBeUndefined();
    p.awaitFirstChatRender(next);
    p.markFirstChatRender("same", 1, 1);
    expect(p.helper.latestChatOpen()?.composerReadyMs).toBeUndefined();
  });

  it("reports numeric page milestones without retaining navigation URLs", () => {
    const profiler = createChatOpenProfiler({ enabled: true, clock: {
      now: () => 30, timeOrigin: 0, measure: performance.measure.bind(performance),
      clearMeasures: performance.clearMeasures.bind(performance),
      getEntriesByType: (type) => type === "navigation" ? [{
        name: "https://private.invalid/?token=synthetic-secret", entryType: "navigation",
        startTime: 0, duration: 20, domInteractive: 10, responseEnd: 5, domContentLoadedEventEnd: 15,
        toJSON: () => ({}),
      }] : [],
    } });
    cleanups.push(profiler.helper.clear);
    expect(profiler.helper.pageTimings()).toMatchObject({ domInteractiveMs: 10, responseEndMs: 5, domContentLoadedMs: 15 });
    expect(JSON.stringify(profiler.helper.pageTimings())).not.toContain("synthetic-secret");
  });

  it("a missing User Timing capability does not interrupt reporting", () => {
    const p = fixture();
    p.measure.mockImplementation(() => { throw new Error("unsupported"); });
    expect(() => complete(p, "chat")).not.toThrow();
    expect(p.helper.latestChatOpen()?.sessionId).toBe("chat");
    expect(p.helper.status().measures).toBe(0);
  });
});
