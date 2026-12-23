import { describe, expect, it } from "vitest";

import {
  draftForSession,
  isActiveSessionSubmitPending,
  isSessionActionBusy,
  isSessionAttachmentPending,
  isUtilityChatNavigationDisabled,
  NavigationIntentCoordinator,
  SessionTransitionCoordinator,
  type SessionTransition,
} from "./session-loading.js";

const openingA: SessionTransition = { id: 1, kind: "open", sessionId: "chat-a" };

describe("navigation intent ownership", () => {
  it("invalidates async side effects after a newer navigation", () => {
    const coordinator = new NavigationIntentCoordinator();
    const archiveIntent = coordinator.current();
    coordinator.begin();

    expect(coordinator.isCurrent(archiveIntent)).toBe(false);
  });
});

describe("session transition ownership", () => {
  it("does not let an obsolete transition clear its replacement", () => {
    const coordinator = new SessionTransitionCoordinator();
    const first = coordinator.begin({ kind: "open", sessionId: "chat-a" });
    const latest = coordinator.begin({ kind: "open", sessionId: "chat-b" });

    expect(coordinator.finish(first)).toBe(latest);
    expect(coordinator.isCurrent(latest)).toBe(true);
    expect(coordinator.finish(latest)).toBeUndefined();
  });

  it("explicitly clears ownership when a client or navigation supersedes the transition", () => {
    const coordinator = new SessionTransitionCoordinator();
    const transition = coordinator.begin({ kind: "open", sessionId: "chat-a" });

    expect(coordinator.supersede()).toBeUndefined();
    expect(coordinator.isCurrent(transition)).toBe(false);
  });
});

describe("session-scoped renderer state", () => {
  it("does not expose a composer draft to another chat", () => {
    const draft = { id: 1, sessionId: "chat-a", text: "rewound", images: [{ mimeType: "image/png" as const, data: "session-scoped-retained-bytes" }] };
    expect(draftForSession(draft, "chat-a")).toBe(draft);
    expect(draftForSession(draft, "chat-b")).toBeUndefined();
  });

  it("only blocks branch actions in the affected chat", () => {
    const busy = new Set(["chat-a"]);
    expect(isSessionActionBusy(busy, "chat-a")).toBe(true);
    expect(isSessionActionBusy(busy, "chat-b")).toBe(false);
  });
});

describe("per-session submit state", () => {
  const pending = new Set(["chat-a"]);

  it("does not disable another chat while the submitted chat runs in the background", () => {
    expect(isActiveSessionSubmitPending(pending, "chat-b", false)).toBe(false);
  });

  it("blocks only the matching chat before its busy state arrives", () => {
    expect(isActiveSessionSubmitPending(pending, "chat-a", false)).toBe(true);
    expect(isActiveSessionSubmitPending(pending, "chat-a", true)).toBe(false);
  });
});

describe("global utility navigation", () => {
  const available = {
    protocolConnected: true,
    protocolReconnecting: false,
    creatingChat: false,
  };

  it("keeps Main Chat, new chat and search available while any existing chat opens", () => {
    // The selected chat is genuinely unavailable for composing, not merely showing a spinner.
    expect(isSessionAttachmentPending({
      transition: openingA,
      activeSessionId: "chat-a",
      remoteSessionId: undefined,
      snapshotSessionId: undefined,
    })).toBe(true);
    expect(isUtilityChatNavigationDisabled(available)).toBe(false);
  });

  it("still blocks global chat actions while creating a chat or reconnecting", () => {
    expect(isUtilityChatNavigationDisabled({ ...available, creatingChat: true })).toBe(true);
    expect(isUtilityChatNavigationDisabled({ ...available, protocolConnected: false })).toBe(true);
    expect(isUtilityChatNavigationDisabled({ ...available, protocolReconnecting: true })).toBe(true);
  });
});

describe("session attachment loading", () => {
  it("does not block an attached chat when its open transition is stale", () => {
    expect(isSessionAttachmentPending({
      transition: openingA,
      activeSessionId: "chat-a",
      remoteSessionId: "chat-a",
      snapshotSessionId: "chat-a",
    })).toBe(false);
  });

  it("blocks the target chat until both the remote and snapshot match", () => {
    expect(isSessionAttachmentPending({
      transition: openingA,
      activeSessionId: "chat-a",
      remoteSessionId: "chat-a",
      snapshotSessionId: undefined,
    })).toBe(true);
    expect(isSessionAttachmentPending({
      transition: openingA,
      activeSessionId: "chat-a",
      remoteSessionId: "chat-b",
      snapshotSessionId: "chat-a",
    })).toBe(true);
  });

  it("does not let an obsolete open block a different active chat", () => {
    expect(isSessionAttachmentPending({
      transition: openingA,
      activeSessionId: "chat-b",
      remoteSessionId: "chat-b",
      snapshotSessionId: "chat-b",
    })).toBe(false);
  });

  it("blocks duplicate actions while a new chat is being created", () => {
    expect(isSessionAttachmentPending({
      transition: { id: 2, kind: "create" },
      activeSessionId: "chat-a",
      remoteSessionId: "chat-a",
      snapshotSessionId: "chat-a",
    })).toBe(true);
  });

  it("stays idle with no owned transition", () => {
    expect(isSessionAttachmentPending({
      transition: undefined,
      activeSessionId: undefined,
      remoteSessionId: undefined,
      snapshotSessionId: undefined,
    })).toBe(false);
  });
});
