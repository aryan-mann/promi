import type { PendingWorkItem } from "@promi/protocol";
import { describe, expect, it } from "vitest";

import { composerSubmitActions, hasPendingMessage, routeComposerSubmit } from "./composer-submit.js";

const message = { kind: "message", id: "msg", text: "First in line", imageCount: 0, status: "queued" } satisfies PendingWorkItem;
const command = { kind: "command", id: "cmd", text: "/compact", imageCount: 0, status: "waiting" } satisfies PendingWorkItem;
const state = { streaming: true, command: false, canSteer: true };

describe("composer submit routing", () => {
  it("steers by default when no message is queued and still offers explicit queueing", () => {
    const actions = composerSubmitActions({ ...state, hasQueue: false });
    expect(actions).toEqual({ primary: "steer", alternate: "queue" });
    expect(routeComposerSubmit(actions.primary, "default")).toBe("steer-default");
    expect(routeComposerSubmit(actions.primary, actions.alternate!)).toBe("submit");
  });

  it("uses the normal queue path when a message is already pending, with steering only as an explicit choice", () => {
    const actions = composerSubmitActions({ ...state, hasQueue: hasPendingMessage([message]) });
    expect(actions).toEqual({ primary: "queue", alternate: "steer" });
    expect(routeComposerSubmit(actions.primary, "default")).toBe("submit");
    expect(routeComposerSubmit(actions.primary, "queue")).toBe("submit");
    expect(routeComposerSubmit(actions.primary, actions.alternate!)).toBe("steer-explicit");
  });

  it("counts waiting and sending messages, but not failed messages or pending commands", () => {
    expect(hasPendingMessage([{ ...message, status: "sending" }])).toBe(true);
    expect(hasPendingMessage([command, { ...message, status: "failed" }])).toBe(false);
    expect(hasPendingMessage()).toBe(false);
  });

  it("preserves command submit, idle send, and the existing no-steer path", () => {
    expect(composerSubmitActions({ ...state, command: true, hasQueue: true })).toEqual({ primary: "command" });
    expect(routeComposerSubmit("command", "steer")).toBe("submit");
    expect(composerSubmitActions({ ...state, streaming: false, hasQueue: false })).toEqual({ primary: "send" });
    expect(composerSubmitActions({ ...state, canSteer: false, hasQueue: false })).toEqual({ primary: "queue" });
  });
});
