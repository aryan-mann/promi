import type { ChatSessionState } from "@promi/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { subscribeToRemoteState } from "./remote-state-subscription.js";

function state(text: string, phase: "idle" | "turn" = "turn"): ChatSessionState {
  const transcript: ChatSessionState["transcript"] = [
    { id: "user", role: "user", timestamp: 1, content: [{ type: "text", text }] },
  ];
  return {
    attached: true,
    transcript,
    snapshot: {
      id: "chat", cwd: "/scratch", createdAt: 1, updatedAt: 1, phase,
      model: { provider: "test", id: "test" }, thinkingLevel: "off", revision: 0,
      transcript, pendingWork: [],
    },
  };
}

function subscription() {
  vi.useFakeTimers();
  vi.stubGlobal("window", globalThis);
  let emit: (value: ChatSessionState) => void = () => {};
  const initial = state("initial");
  const onState = vi.fn();
  const unsubscribe = vi.fn();
  const dispose = subscribeToRemoteState({
    state: initial,
    subscribe(listener) {
      emit = listener;
      listener(initial);
      return unsubscribe;
    },
  }, onState);
  return { emit: (value: ChatSessionState) => emit(value), onState, dispose, unsubscribe };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("remote display scheduling", () => {
  it("coalesces content deltas without repeating the initial snapshot", () => {
    const { emit, onState } = subscription();
    expect(onState).not.toHaveBeenCalled();
    emit(state("first"));
    const latest = state("latest");
    emit(latest);
    vi.advanceTimersByTime(49);
    expect(onState).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onState).toHaveBeenCalledExactlyOnceWith(latest);
  });

  it.each(["message", "replacement", "completion", "detach"])("flushes %s immediately and cancels stale content", (change) => {
    const { emit, onState } = subscription();
    emit(state("pending"));
    const next = state("latest", change === "completion" ? "idle" : "turn");
    if (change === "message" || change === "replacement") {
      next.transcript = [...(change === "message" ? next.transcript : []), {
        id: "next", role: "user", timestamp: 2, content: [{ type: "text", text: "next" }],
      }];
      next.snapshot = { ...next.snapshot, transcript: next.transcript };
    }
    if (change === "detach") next.attached = false;
    emit(next);
    expect(onState).toHaveBeenCalledExactlyOnceWith(next);
    vi.advanceTimersByTime(50);
    expect(onState).toHaveBeenCalledTimes(1);
  });

  it("cancels pending rendering on unsubscribe", () => {
    const { emit, onState, dispose, unsubscribe } = subscription();
    emit(state("pending"));
    dispose();
    vi.advanceTimersByTime(50);
    expect(onState).not.toHaveBeenCalled();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("shows queued work and status changes immediately without flushing unchanged work", () => {
    const { emit, onState } = subscription();
    const queued = state("queued");
    queued.snapshot.pendingWork = [{
      id: "00000000-0000-4000-8000-000000000001", kind: "message",
      text: "next", imageCount: 0, status: "queued",
    }];
    emit(queued);
    expect(onState).toHaveBeenCalledExactlyOnceWith(queued);
    emit({ ...queued, snapshot: { ...queued.snapshot, pendingWork: queued.snapshot.pendingWork.map((item) => ({ ...item })) } });
    expect(onState).toHaveBeenCalledTimes(1);
    const sending = { ...queued, snapshot: { ...queued.snapshot, pendingWork: queued.snapshot.pendingWork.map((item) => item.kind === "message" ? { ...item, status: "sending" as const } : item) } };
    emit(sending);
    expect(onState).toHaveBeenLastCalledWith(sending);
    vi.advanceTimersByTime(50);
    expect(onState).toHaveBeenCalledTimes(2);
  });
});
