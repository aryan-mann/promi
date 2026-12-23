/// <reference types="vite/client" />
import type { PerformanceSnapshot } from "@promi/protocol";

/** Production opt-in is read once, at module load. */
export const CHAT_OPEN_PROFILING_STORAGE_KEY = "promi-performance";
export const CHAT_OPEN_PROFILE_LIMITS = { pending: 32, bootstrapSessions: 100, reports: 50, measures: 100 } as const;
const MAX_PENDING_AGE_MS = 60_000;

export function chatOpenProfilingEnabled(dev: boolean, storage: Pick<Storage, "getItem"> | undefined): boolean {
  if (dev) return true;
  try {
    return storage?.getItem(CHAT_OPEN_PROFILING_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export type ChatBootstrapPhase = "react-mount" | "connection" | "app-state" | "secondary-state" | "protocol-connect" | "trajectory";
export interface ChatBootstrapTiming {
  phase: ChatBootstrapPhase;
  durationMs: number;
  details: Readonly<Record<string, string | number>>;
}

/** Retain only known counts/identity, never arbitrary caller details or raw Server-Timing text. */
export function chatBootstrapTiming(
  phase: ChatBootstrapPhase,
  durationMs: number,
  details: Readonly<Record<string, string | number>> = {},
): ChatBootstrapTiming {
  const safe: Record<string, string | number> = {};
  if (typeof details.sessionId === "string") safe.sessionId = details.sessionId;
  if (typeof details.traceId === "string" && /^[a-f0-9-]{36}$/i.test(details.traceId)) safe.traceId = details.traceId;
  if (["bootstrap", "chats", "settings", "models", "activity", "automations"].includes(String(details.section))) safe.section = String(details.section);
  for (const key of ["items", "bytes", "transcriptItems", "bodyReadMs", "validationMs", "serverMs"]) {
    const value = details[key];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) safe[key] = value;
  }
  return { phase, durationMs: round(durationMs) ?? 0, details: safe };
}

export interface ChatOpenProfile {
  id: string;
  sessionId: string;
  startedAt: number;
  cache?: "cached" | "uncached" | "unknown";
  attachMs?: number;
  hydrateMs?: number;
  disposeMs?: number;
  acquireAndFoldMs?: number;
  snapshotReadMs?: number;
  readyAt?: number;
  composerReadyAt?: number;
}

export interface ChatOpenReport {
  kind: "chat-open";
  id: string;
  sessionId: string;
  cache: "cached" | "uncached" | "unknown";
  startedAtEpochMs: number;
  attachMs?: number;
  hydrateMs?: number;
  disposeMs?: number;
  acquireAndFoldMs?: number;
  snapshotReadMs?: number;
  firstRenderMs?: number;
  totalMs: number;
  composerReadyMs?: number;
  transcriptItems: number;
  renderedGroups: number;
}
export type RendererProfileReport = ChatOpenReport | {
  kind: "bootstrap";
  phase: ChatBootstrapPhase | "conversation-render";
  durationMs: number;
  details: Readonly<Record<string, string | number>>;
};

export interface TimingDistribution {
  count: number;
  minMs: number;
  medianMs: number;
  p95Ms: number;
  maxMs: number;
}

function distribution(values: number[]): TimingDistribution | undefined {
  values.sort((a, b) => a - b);
  const minMs = values[0];
  const maxMs = values.at(-1);
  if (minMs === undefined || maxMs === undefined) return undefined;
  return {
    count: values.length, minMs, maxMs,
    medianMs: values[Math.ceil(values.length * 0.5) - 1] ?? minMs,
    p95Ms: values[Math.ceil(values.length * 0.95) - 1] ?? maxMs,
  };
}

/** Factory keeps ownership explicit and permits deterministic tests without browser globals. */
export function createChatOpenProfiler(options: {
  enabled: boolean;
  observeLongTasks?: boolean;
  clock?: Pick<Performance, "now" | "timeOrigin" | "measure" | "clearMeasures" | "getEntriesByType">;
  log?: (label: string, report: RendererProfileReport) => void;
}) {
  const clock = options.clock ?? performance;
  const pending = new Map<string, ChatOpenProfile>();
  const bootstrapSessions = new Set<string>();
  const reports: RendererProfileReport[] = [];
  const measures: string[] = [];
  const longTasks: number[] = [];
  let longTaskObserver: PerformanceObserver | undefined;
  if (options.enabled && options.observeLongTasks && typeof PerformanceObserver !== "undefined") {
    try {
      longTaskObserver = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          longTasks.push(entry.duration);
          if (longTasks.length > 64) longTasks.shift();
        }
      });
      longTaskObserver.observe({ type: "longtask", buffered: true });
    } catch { /* The Long Tasks API is not available on every browser. */ }
  }
  const namespace = `promi:renderer:${crypto.randomUUID()}`;
  let sequence = 0;
  let mounted = false;
  function entries(type: string): PerformanceEntryList {
    if (!options.enabled) return [];
    try { return clock.getEntriesByType(type); } catch { return []; }
  }
  // Read numeric fields only: navigation.name includes the URL and may contain credentials.
  const navigation = entries("navigation")[0];
  const domInteractive = navigation && "domInteractive" in navigation && typeof navigation.domInteractive === "number"
    ? navigation.domInteractive : undefined;
  const rendererStartedAt = domInteractive && domInteractive > 0 ? domInteractive : clock.now();

  function prune(): void {
    const now = clock.now();
    for (const [sessionId, profile] of pending) {
      if (now - profile.startedAt >= MAX_PENDING_AGE_MS) pending.delete(sessionId);
    }
  }
  function record(report: RendererProfileReport): void {
    reports.push(report);
    if (reports.length > CHAT_OPEN_PROFILE_LIMITS.reports) reports.shift();
    options.log?.(report.kind === "chat-open" ? "[chat-open]" : "[chat-bootstrap]", report);
  }
  function measure(label: string, start: number, end: number): void {
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return;
    const name = `${namespace}:${label}:${++sequence}`;
    try {
      clock.measure(name, { start: Math.max(0, start), end });
      measures.push(name);
      if (measures.length > CHAT_OPEN_PROFILE_LIMITS.measures) {
        const oldest = measures.shift();
        if (oldest) clock.clearMeasures(oldest);
      }
    } catch { /* Profiling must never interrupt opening a conversation. */ }
  }
  function current(profile: ChatOpenProfile): boolean {
    prune();
    return pending.get(profile.sessionId) === profile;
  }
  function beginChatOpen(sessionId: string, details: { cached?: boolean } = {}): ChatOpenProfile {
    const profile: ChatOpenProfile = {
      id: crypto.randomUUID(), sessionId, startedAt: clock.now(),
      cache: details.cached === undefined ? "unknown" : details.cached ? "cached" : "uncached",
    };
    if (options.enabled) {
      prune();
      pending.delete(sessionId);
      pending.set(sessionId, profile);
      if (pending.size > CHAT_OPEN_PROFILE_LIMITS.pending) {
        const oldest = pending.keys().next().value;
        if (oldest !== undefined) pending.delete(oldest);
      }
    }
    return profile;
  }
  function markChatOpenPhase(profile: ChatOpenProfile, phase: "dispose" | "acquire-and-fold" | "snapshot-read" | "attach" | "hydrate", durationMs: number): void {
    if (!options.enabled || !current(profile)) return;
    if (phase === "dispose") profile.disposeMs = round(durationMs);
    else if (phase === "acquire-and-fold") profile.acquireAndFoldMs = round(durationMs);
    else if (phase === "attach") profile.attachMs = round(durationMs);
    else if (phase === "hydrate") profile.hydrateMs = round(durationMs);
    else profile.snapshotReadMs = round(durationMs);
  }
  function awaitFirstChatRender(profile: ChatOpenProfile): void {
    if (options.enabled && current(profile) && profile.readyAt === undefined) profile.readyAt = clock.now();
  }
  function markFirstChatRender(sessionId: string | undefined, transcriptItems: number, renderedGroups: number): void {
    if (!options.enabled || !sessionId) return;
    prune();
    const profile = pending.get(sessionId);
    if (!profile || profile.readyAt === undefined) return;
    pending.delete(sessionId);
    const end = clock.now();
    measure(`chat-open:${profile.id}`, profile.startedAt, end);
    record({
      kind: "chat-open", id: profile.id, sessionId, cache: profile.cache ?? "unknown",
      startedAtEpochMs: clock.timeOrigin + profile.startedAt,
      disposeMs: profile.disposeMs, acquireAndFoldMs: profile.acquireAndFoldMs,
      attachMs: profile.attachMs, hydrateMs: profile.hydrateMs, snapshotReadMs: profile.snapshotReadMs,
      firstRenderMs: round(end - profile.readyAt), totalMs: round(end - profile.startedAt) ?? 0,
      composerReadyMs: profile.composerReadyAt === undefined ? undefined : round(profile.composerReadyAt - profile.startedAt),
      transcriptItems, renderedGroups,
    });
  }
  /** Call when interactive, using the exact open handle. Works before or after first render. */
  function markChatOpenComposerReady(profile: ChatOpenProfile): void {
    if (!options.enabled) return;
    if (current(profile)) {
      profile.composerReadyAt ??= clock.now();
      return;
    }
    const index = reports.findIndex((report) => report.kind === "chat-open" && report.id === profile.id);
    const report = reports[index];
    if (report?.kind === "chat-open" && report.composerReadyMs === undefined) {
      reports[index] = { ...report, composerReadyMs: round(clock.now() - profile.startedAt) };
    }
  }
  function abandonChatOpen(profile: ChatOpenProfile): void {
    if (pending.get(profile.sessionId) === profile) pending.delete(profile.sessionId);
  }
  function markChatBootstrapPhase(phase: ChatBootstrapPhase, durationMs: number, details: Readonly<Record<string, string | number>> = {}): void {
    if (!options.enabled) return;
    const timing = chatBootstrapTiming(phase, durationMs, details);
    const end = clock.now();
    measure(`bootstrap:${phase}`, end - timing.durationMs, end);
    record({ kind: "bootstrap", ...timing });
  }
  function markRendererMounted(): void {
    if (!options.enabled || mounted) return;
    mounted = true;
    markChatBootstrapPhase("react-mount", clock.now() - rendererStartedAt);
  }
  function markBootstrapConversationRender(sessionId: string | undefined, transcriptItems: number): void {
    if (!options.enabled || !sessionId || bootstrapSessions.has(sessionId)) return;
    bootstrapSessions.add(sessionId);
    if (bootstrapSessions.size > CHAT_OPEN_PROFILE_LIMITS.bootstrapSessions) {
      const oldest = bootstrapSessions.values().next().value;
      if (oldest !== undefined) bootstrapSessions.delete(oldest);
    }
    const end = clock.now();
    measure("bootstrap:conversation", rendererStartedAt, end);
    record({ kind: "bootstrap", phase: "conversation-render", durationMs: round(end - rendererStartedAt) ?? 0, details: { sessionId, transcriptItems } });
  }
  const disconnects = { workspace: 0, chat: 0, invalidState: 0, presentation: 0 };
  function markDisconnect(channel: "workspace" | "chat", reason?: string) {
    if (!options.enabled) return;
    // Count a fixed set of causes. A transport error can carry private data.
    if (channel === "workspace") disconnects.workspace++;
    else if (reason === "Invalid conversation state" || reason === "Invalid conversation presentation") disconnects.invalidState++;
    else if (reason === "Conversation presentation unavailable") disconnects.presentation++;
    else disconnects.chat++;
  }
  const helper = {
    disconnects: () => ({ ...disconnects }),
    reports: (): readonly RendererProfileReport[] => structuredClone(reports),
    latestChatOpen: (): ChatOpenReport | undefined => structuredClone(reports.findLast((report): report is ChatOpenReport => report.kind === "chat-open")),
    summary: (cache?: ChatOpenReport["cache"]) => {
      const opens = reports.filter((report): report is ChatOpenReport => report.kind === "chat-open" && (cache === undefined || report.cache === cache));
      const timings: Record<string, TimingDistribution | undefined> = {};
      for (const key of ["totalMs", "firstRenderMs", "disposeMs", "acquireAndFoldMs", "attachMs", "hydrateMs", "snapshotReadMs", "composerReadyMs"] as const) {
        timings[key] = distribution(opens.flatMap((report) => {
          const value = report[key];
          return value === undefined ? [] : [value];
        }));
      }
      return { retainedOpens: opens.length, timings };
    },
    mainThread: () => ({ longTasks: distribution([...longTasks]) }),
    pageTimings: () => {
      const paints = entries("paint");
      return {
        domInteractiveMs: round(domInteractive),
        responseEndMs: round(navigation && "responseEnd" in navigation && typeof navigation.responseEnd === "number" ? navigation.responseEnd : undefined),
        domContentLoadedMs: round(navigation && "domContentLoadedEventEnd" in navigation && typeof navigation.domContentLoadedEventEnd === "number" ? navigation.domContentLoadedEventEnd : undefined),
        firstPaintMs: round(paints.find((entry) => entry.name === "first-paint")?.startTime),
        firstContentfulPaintMs: round(paints.find((entry) => entry.name === "first-contentful-paint")?.startTime),
      };
    },
    status: () => {
      prune();
      return { enabled: options.enabled, pending: pending.size, bootstrapSessions: bootstrapSessions.size, reports: reports.length, measures: measures.length };
    },
    close: () => {
      longTaskObserver?.disconnect();
      for (const name of measures) clock.clearMeasures(name);
      measures.length = 0;
      pending.clear(); bootstrapSessions.clear(); reports.length = 0; longTasks.length = 0;
    },
    clear: () => {
      disconnects.workspace = disconnects.chat = disconnects.invalidState = disconnects.presentation = 0;
      pending.clear(); bootstrapSessions.clear(); reports.length = 0; longTasks.length = 0;
      for (const name of measures) clock.clearMeasures(name);
      measures.length = 0;
    },
  };
  return { markDisconnect, beginChatOpen, markChatOpenPhase, awaitFirstChatRender, markFirstChatRender, markChatOpenComposerReady,
    abandonChatOpen, markChatBootstrapPhase, markRendererMounted, markBootstrapConversationRender, helper };
}

function round(value: number | undefined): number | undefined {
  return value === undefined || !Number.isFinite(value) || value < 0 ? undefined : Math.round(value * 10) / 10;
}

let storage: Storage | undefined;
try { storage = typeof localStorage === "undefined" ? undefined : localStorage; } catch { /* denied */ }
const profiler = createChatOpenProfiler({
  observeLongTasks: true,
  enabled: chatOpenProfilingEnabled(import.meta.env.DEV, storage),
  log: (label, report) => console.debug(label, JSON.stringify(report)),
});
export const { markDisconnect, beginChatOpen, markChatOpenPhase, awaitFirstChatRender, markFirstChatRender,
  markChatOpenComposerReady, abandonChatOpen, markChatBootstrapPhase, markRendererMounted,
  markBootstrapConversationRender } = profiler;

if (import.meta.hot) import.meta.hot.dispose(() => profiler.helper.close());

declare global {
  interface Window { promiChatOpenPerformance?: typeof profiler.helper & { core(): Promise<PerformanceSnapshot> }; }
}
// Separate namespace: message-send-profiler owns and replaces window.promiPerformance.
if (profiler.helper.status().enabled && typeof window !== "undefined") {
  window.promiChatOpenPerformance = {
    ...profiler.helper,
    async core() {
      const [{ api }, { fetchPerformanceSnapshot }] = await Promise.all([import("./api.js"), import("@promi/client")]);
      return fetchPerformanceSnapshot(await api().coreConnection());
    },
  };
}
