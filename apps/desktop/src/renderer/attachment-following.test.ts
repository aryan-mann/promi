import { describe, expect, it } from "vitest";
import { serverAttachmentToFollow } from "./attachment-following.js";

const moved = { serverId: "server", attachmentId: "target-attachment", sessionId: "target" };
const input = {
  attachment: moved, currentClient: true, selecting: false, sourceId: "source", activeId: "source",
  transitionPending: false, routeLoading: false, automationsOpen: false, followingAttachmentId: undefined,
};

describe("renderer attachment following selection policy (unit, not browser execution)", () => {
  it("follows a product attachment identity without constructing a second selection", () => {
    expect(serverAttachmentToFollow(input)).toBe(moved);
  });
  it.each([
    { currentClient: false }, { selecting: true }, { attachment: undefined }, { attachment: null }, { sourceId: undefined },
    { activeId: "other" }, { sourceId: "target", activeId: "target" }, { transitionPending: true },
    { routeLoading: true }, { automationsOpen: true }, { followingAttachmentId: "target-attachment" },
  ])("does not override explicit navigation, retired clients or already owned views: %j", (override) => {
    expect(serverAttachmentToFollow({ ...input, ...override })).toBeUndefined();
  });
  it("can follow a second server move while the first exact view is hydrating", () => {
    const next = { ...moved, attachmentId: "next-attachment", sessionId: "next" };
    expect(serverAttachmentToFollow({ ...input, attachment: next, sourceId: "target", activeId: "target", followingAttachmentId: moved.attachmentId })).toBe(next);
  });
});
