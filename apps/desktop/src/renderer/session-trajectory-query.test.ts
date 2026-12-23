import type { CoreConnection, SessionTrajectory } from "@promi/protocol";
import { describe, expect, it } from "vitest";

import {
  matchingTrajectory,
  previewFromAttachment,
  sessionTrajectoryOptions,
} from "./session-trajectory-query.js";

const connection: CoreConnection = {
  httpOrigin: "http://127.0.0.1:1234",
  serverId: "00000000-0000-4000-8000-000000000001",
  webSocketUrl: "ws://127.0.0.1:1234/pi",
  token: "secret",
};
const trajectory: SessionTrajectory = {
  sessionId: "chat-a",
  title: "Chat A",
  revision: "1-2",
  updatedAt: 2,
  items: [],
};

describe("session trajectory query", () => {
  it("keys requests by route identity so navigation cancels and replaces the observer", () => {
    expect(sessionTrajectoryOptions(connection, "chat-a").queryKey).not.toEqual(
      sessionTrajectoryOptions(connection, "chat-b").queryKey,
    );
  });

  it("does not reuse a preview from an earlier core generation at the same origin", () => {
    expect(sessionTrajectoryOptions(connection, "chat-a").queryKey).not.toEqual(
      sessionTrajectoryOptions({ ...connection, serverId: "00000000-0000-4000-8000-000000000002" }, "chat-a").queryKey,
    );
  });

  it("keeps only a matching read-only transcript for a warm return", () => {
    const attachment = { serverId: connection.serverId, sessionId: "chat-a", attachmentId: "first" };
    const snapshot = {
      id: "chat-a", cwd: "/", name: "Chat A", revision: 3, createdAt: 1, updatedAt: 2, phase: "idle" as const,
      transcript: [], pendingWork: [], model: { provider: "fixture", id: "test" }, thinkingLevel: "off" as const,
    };
    expect(previewFromAttachment(connection, attachment, snapshot)).toEqual({ ...trajectory, revision: "first/3" });
    expect(previewFromAttachment(connection, { ...attachment, serverId: "old" }, snapshot)).toBeUndefined();
    expect(previewFromAttachment(connection, attachment, { ...snapshot, id: "chat-b" })).toBeUndefined();
  });

  it("never renders a late trajectory for another route", () => {
    expect(matchingTrajectory(trajectory, "chat-b")).toBeUndefined();
    expect(matchingTrajectory(trajectory, "chat-a")).toBe(trajectory);
  });
});
