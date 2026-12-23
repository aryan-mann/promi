/// <reference types="vite/client" />

import type { WebSocketHandledProfile, WebSocketReceiveProfile } from "@promi/client";
import { chordFrameDiagnostic } from "./chord-frame-diagnostics.js";
import type { TranscriptItem } from "@promi/protocol";

const active = new Map<string, MessageSendProfile>();
const reports: MessageSendReport[] = [];
const MAX_REPORTS = 20;
let latestLargeFrame: Pick<WebSocketReceiveProfile, "data" | "bytes"> | undefined;

interface MessageSendProfile {
  id: string;
  sessionId: string;
  startedAt: number;
  startedAtEpochMs: number;
  heartbeatTimer?: ReturnType<typeof setInterval>;
  timeoutTimer?: ReturnType<typeof setTimeout>;
  heartbeatAt: number;
  heartbeatTicks: number;
  maxHeartbeatGapMs: number;
  handlerAt?: number;
  remoteSubmitAt?: number;
  remoteSubmitResolvedAt?: number;
  pendingClearScheduledAt?: number;
  firstSocketFrameAt?: number;
  firstSocketFrameBytes?: number;
  firstSocketFrameKind?: string;
  firstSocketHandlingCompletedAt?: number;
  socketFramesBeforeUser: number;
  maxSocketHandlingMsBeforeUser: number;
  protocolStateReceivedAt?: number;
  renderDispatchAt?: number;
  reactCommitAt?: number;
  pendingCommitAt?: number;
  pendingMicrotaskAt?: number;
  pendingTimeoutAt?: number;
  pendingRafAt?: number;
  pendingSecondRafAt?: number;
  composerReadyAt?: number;
  baselineTranscriptItems?: number;
  receivedTranscriptItems?: number;
}

export interface MessageSendReport {
  sessionId: string;
  totalMs: number;
  submittedAtEpochMs: number;
  composerToHandlerMs?: number;
  handlerToRemoteSubmitMs?: number;
  remoteSubmitToResolvedMs?: number;
  resolvedToPendingClearScheduledMs?: number;
  pendingClearScheduledToComposerReadyMs?: number;
  remoteSubmitToFirstSocketFrameMs?: number;
  firstSocketFrameBytes?: number;
  firstSocketFrameKind?: string;
  firstSocketFrameHandlingMs?: number;
  socketFramesBeforeUser: number;
  maxSocketHandlingMsBeforeUser: number;
  remoteSubmitToPendingCommitMs?: number;
  pendingCommitToMicrotaskMs?: number;
  pendingCommitToTimeoutMs?: number;
  pendingCommitToRafMs?: number;
  pendingRafToSecondRafMs?: number;
  remoteSubmitToProtocolStateMs?: number;
  protocolStateToRenderDispatchMs?: number;
  renderDispatchToReactCommitMs?: number;
  reactCommitToPaintMs?: number;
  submitToComposerReadyMs?: number;
  heartbeatTicks: number;
  maxHeartbeatGapMs: number;
  transcriptItems?: number;
}

declare global {
  interface Window {
    promiPerformance?: {
      latestMessageSend(): MessageSendReport | undefined;
      messageSends(): readonly MessageSendReport[];
      benchmarkLatestLargeFrame(): { bytes: number; decodeMs: number; kinds: string[] } | undefined;
      clear(): void;
    };
  }
}

export function beginMessageSend(sessionId: string | undefined): void {
  if (!import.meta.env.DEV || !sessionId) return;
  const previous = active.get(sessionId);
  if (previous) clearMarks(previous);
  const startedAt = performance.now();
  const profile: MessageSendProfile = {
    id: crypto.randomUUID(),
    sessionId,
    startedAt,
    startedAtEpochMs: Date.now(),
    heartbeatAt: startedAt,
    heartbeatTicks: 0,
    maxHeartbeatGapMs: 0,
    socketFramesBeforeUser: 0,
    maxSocketHandlingMsBeforeUser: 0,
  };
  profile.heartbeatTimer = setInterval(() => {
    const at = performance.now();
    profile.maxHeartbeatGapMs = Math.max(profile.maxHeartbeatGapMs, at - profile.heartbeatAt);
    profile.heartbeatAt = at;
    profile.heartbeatTicks += 1;
  }, 50);
  active.set(sessionId, profile);
  profile.timeoutTimer = setTimeout(() => {
    if (active.get(sessionId) === profile) abandonMessageSend(sessionId);
  }, 60_000);
  performance.mark(markName(profile, "composer-submit"));
}

export function markMessageSendHandler(sessionId: string, transcriptItems: number): void {
  const profile = active.get(sessionId);
  if (!profile) return;
  profile.handlerAt = performance.now();
  profile.baselineTranscriptItems = transcriptItems;
  performance.mark(markName(profile, "handler"));
}

export function markMessageRemoteSubmit(sessionId: string): void {
  const profile = active.get(sessionId);
  if (!profile) return;
  profile.remoteSubmitAt = performance.now();
  performance.mark(markName(profile, "remote-submit"));
}

export function markMessageRemoteSubmitResolved(sessionId: string): void {
  const profile = active.get(sessionId);
  if (!profile) return;
  profile.remoteSubmitResolvedAt = performance.now();
}

export function markMessagePendingClearScheduled(sessionId: string): void {
  const profile = active.get(sessionId);
  if (!profile) return;
  profile.pendingClearScheduledAt = performance.now();
}

export function markMessageSocketFrame(profile: WebSocketReceiveProfile): void {
  if (!import.meta.env.DEV || active.size === 0) return;
  const frameKind = profile.bytes <= 4_096
    ? chordFrameDiagnostic(profile.data)
    : `large:${profile.bytes}`;
  for (const pending of active.values()) {
    if (pending.firstSocketFrameAt === undefined) {
      pending.firstSocketFrameAt = profile.receivedAt;
      pending.firstSocketFrameBytes = profile.bytes;
      if (profile.bytes > 4_096) latestLargeFrame = { data: profile.data, bytes: profile.bytes };
      pending.firstSocketFrameKind = frameKind;
    }
    if (pending.protocolStateReceivedAt === undefined) pending.socketFramesBeforeUser += 1;

  }
}

export function markMessageSocketFrameHandled(profile: WebSocketHandledProfile): void {
  for (const pending of active.values()) {
    if (pending.protocolStateReceivedAt === undefined) {
      pending.maxSocketHandlingMsBeforeUser = Math.max(
        pending.maxSocketHandlingMsBeforeUser,
        profile.handlingMs,
      );
    }
    if (pending.firstSocketFrameAt === profile.receivedAt) {
      pending.firstSocketHandlingCompletedAt = profile.handledAt;
    }
  }
}

export function markMessageSendStateReceived(
  sessionId: string,
  transcript: readonly TranscriptItem[],
): void {
  const profile = active.get(sessionId);
  if (!profile || profile.protocolStateReceivedAt !== undefined) return;
  const baseline = profile.baselineTranscriptItems;
  if (baseline === undefined || !transcript.slice(baseline).some((item) => item.role === "user")) return;
  profile.protocolStateReceivedAt = performance.now();
  profile.receivedTranscriptItems = transcript.length;
  performance.mark(markName(profile, "protocol-state-received"));
}

export function markMessageSendRenderDispatch(sessionId: string): void {
  const profile = active.get(sessionId);
  if (!profile || profile.protocolStateReceivedAt === undefined || profile.renderDispatchAt !== undefined) return;
  profile.renderDispatchAt = performance.now();
  performance.mark(markName(profile, "render-dispatch"));
}

export function markMessageSendReactCommit(
  sessionId: string | undefined,
  transcript: readonly TranscriptItem[],
): void {
  if (!sessionId) return;
  const profile = active.get(sessionId);
  if (
    !profile ||
    profile.renderDispatchAt === undefined ||
    profile.reactCommitAt !== undefined ||
    transcript.length < (profile.receivedTranscriptItems ?? Number.POSITIVE_INFINITY)
  ) {
    return;
  }
  profile.reactCommitAt = performance.now();
  performance.mark(markName(profile, "react-commit"));
  requestAnimationFrame(() => {
    requestAnimationFrame(() => finishMessageSend(profile));
  });
}

export function markMessagePendingCommit(sessionId: string): void {
  const profile = active.get(sessionId);
  if (!profile || profile.pendingCommitAt !== undefined) return;
  profile.pendingCommitAt = performance.now();
  performance.mark(markName(profile, "pending-commit"));
  queueMicrotask(() => {
    if (active.get(sessionId) !== profile) return;
    profile.pendingMicrotaskAt = performance.now();
  });
  setTimeout(() => {
    if (active.get(sessionId) !== profile) return;
    profile.pendingTimeoutAt = performance.now();
  }, 0);
  requestAnimationFrame(() => {
    if (active.get(sessionId) !== profile) return;
    profile.pendingRafAt = performance.now();
    requestAnimationFrame(() => {
      if (active.get(sessionId) !== profile) return;
      profile.pendingSecondRafAt = performance.now();
    });
  });
}

export function markMessageComposerReady(sessionId: string): void {
  const profile = active.get(sessionId);
  if (!profile || profile.composerReadyAt !== undefined) return;
  profile.composerReadyAt = performance.now();
  performance.mark(markName(profile, "composer-ready"));
}

export function abandonMessageSend(sessionId: string): void {
  const profile = active.get(sessionId);
  if (!profile) return;
  active.delete(sessionId);
  clearMarks(profile);
}

export function messageSendReport(
  profile: MessageSendProfile,
  paintedAt: number,
): MessageSendReport {
  return {
    sessionId: profile.sessionId,
    totalMs: round(paintedAt - profile.startedAt),
    submittedAtEpochMs: profile.startedAtEpochMs,
    composerToHandlerMs: duration(profile.startedAt, profile.handlerAt),
    handlerToRemoteSubmitMs: duration(profile.handlerAt, profile.remoteSubmitAt),
    remoteSubmitToResolvedMs: duration(profile.remoteSubmitAt, profile.remoteSubmitResolvedAt),
    resolvedToPendingClearScheduledMs: duration(
      profile.remoteSubmitResolvedAt,
      profile.pendingClearScheduledAt,
    ),
    pendingClearScheduledToComposerReadyMs: duration(
      profile.pendingClearScheduledAt,
      profile.composerReadyAt,
    ),
    remoteSubmitToFirstSocketFrameMs: duration(profile.remoteSubmitAt, profile.firstSocketFrameAt),
    firstSocketFrameBytes: profile.firstSocketFrameBytes,
    firstSocketFrameKind: profile.firstSocketFrameKind,
    firstSocketFrameHandlingMs: duration(
      profile.firstSocketFrameAt,
      profile.firstSocketHandlingCompletedAt,
    ),
    socketFramesBeforeUser: profile.socketFramesBeforeUser,
    maxSocketHandlingMsBeforeUser: round(profile.maxSocketHandlingMsBeforeUser),
    remoteSubmitToPendingCommitMs: duration(profile.remoteSubmitAt, profile.pendingCommitAt),
    pendingCommitToMicrotaskMs: duration(profile.pendingCommitAt, profile.pendingMicrotaskAt),
    pendingCommitToTimeoutMs: duration(profile.pendingCommitAt, profile.pendingTimeoutAt),
    pendingCommitToRafMs: duration(profile.pendingCommitAt, profile.pendingRafAt),
    pendingRafToSecondRafMs: duration(profile.pendingRafAt, profile.pendingSecondRafAt),
    remoteSubmitToProtocolStateMs: duration(profile.remoteSubmitAt, profile.protocolStateReceivedAt),
    protocolStateToRenderDispatchMs: duration(profile.protocolStateReceivedAt, profile.renderDispatchAt),
    renderDispatchToReactCommitMs: duration(profile.renderDispatchAt, profile.reactCommitAt),
    reactCommitToPaintMs: duration(profile.reactCommitAt, paintedAt),
    submitToComposerReadyMs: duration(profile.startedAt, profile.composerReadyAt),
    heartbeatTicks: profile.heartbeatTicks,
    maxHeartbeatGapMs: round(profile.maxHeartbeatGapMs),
    transcriptItems: profile.receivedTranscriptItems,
  };
}

function finishMessageSend(profile: MessageSendProfile): void {
  if (active.get(profile.sessionId) !== profile) return;
  const paintedAt = performance.now();
  performance.mark(markName(profile, "painted"));
  performance.measure(
    `promi:message-send:${profile.sessionId}`,
    markName(profile, "composer-submit"),
    markName(profile, "painted"),
  );
  const report = messageSendReport(profile, paintedAt);
  reports.push(report);
  if (reports.length > MAX_REPORTS) reports.splice(0, reports.length - MAX_REPORTS);
  console.debug("[message-send]", JSON.stringify(report));
  active.delete(profile.sessionId);
  clearMarks(profile);
}

function duration(start: number | undefined, end: number | undefined): number | undefined {
  return start === undefined || end === undefined ? undefined : round(end - start);
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

function markName(profile: MessageSendProfile, phase: string): string {
  return `promi:message-send:${profile.id}:${phase}`;
}

function clearMarks(profile: MessageSendProfile): void {
  clearInterval(profile.heartbeatTimer);
  clearTimeout(profile.timeoutTimer);
  for (const phase of [
    "composer-submit",
    "handler",
    "remote-submit",
    "protocol-state-received",
    "render-dispatch",
    "react-commit",
    "pending-commit",
    "composer-ready",
    "painted",
  ]) {
    performance.clearMarks(markName(profile, phase));
  }
}

if (import.meta.env.DEV && typeof window !== "undefined") {
  window.promiPerformance = {
    latestMessageSend: () => reports.at(-1),
    messageSends: () => [...reports],
    benchmarkLatestLargeFrame: () => {
      if (!latestLargeFrame) return undefined;
      const startedAt = performance.now();
      const kind = chordFrameDiagnostic(latestLargeFrame.data);
      return {
        bytes: latestLargeFrame.bytes,
        // JSON parsing/classification only, not Chord validation or replica application.
        decodeMs: round(performance.now() - startedAt),
        kinds: [kind],
      };
    },
    clear: () => {
      reports.length = 0;
      latestLargeFrame = undefined;
    },
  };
}
