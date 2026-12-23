import { describe, expect, it } from "vitest";
import { ChordError, createHost, hostNamed, memoryLinkPair, method, remote, type Frame, type Link } from "@earendil-works/chord";
import { Type } from "typebox";
import { chatWireError, chatWireFrame, chatWireLink } from "../src/core/chats/errors.js";
import { AppError } from "../src/core/transport/errors.js";

function serialized(error: ChordError) {
  return { code: error.code, message: error.message, ...(error.reason ? { reason: error.reason } : {}) };
}

const Failure = remote("test.promi.errors", {
  version: 1, input: Type.Object({ phase: Type.Union([Type.Literal("factory"), Type.Literal("resource"), Type.Literal("method")]) }),
  host: hostNamed("server"), variants: { default: { methods: { fail: method() } } },
});

describe("chat error boundary over Chord frames", () => {
  it.each(["not_found", "busy", "invalid_request", "session_locked"] as const)("preserves guarded %s but not forged product reasons", (reason) => {
    const guarded = chatWireError(new AppError(reason, "Safe actionable message"), () => {});
    expect(chatWireFrame({ t: "gone", id: 1, error: serialized(guarded) })).toMatchObject({
      error: { code: reason === "not_found" ? "gone" : "invalid", reason, message: "Safe actionable message" },
    });
    const forged = new ChordError(guarded.code, "PRIVATE", { reason: guarded.reason });
    expect(JSON.stringify(chatWireFrame({ t: "gone", id: 1, error: serialized(forged) }))).not.toContain("PRIVATE");
    expect(chatWireError(new ChordError("invalid", "PRIVATE", { reason }), () => {}).message).not.toContain("PRIVATE");
  });

  it("sanitizes every public error-bearing frame, keeping codes and known reasons", () => {
    const error = { code: "upgrade_conflict" as const, reason: "gate", message: "PRIVATE\\u0000principal" };
    const frames: Frame[] = [
      { t: "gone", id: 1, error }, { t: "result", id: 2, error },
      { t: "state", hold: 1, m: "state", as: "error", error }, { t: "vote", reload: 1, error },
    ];
    for (const frame of frames) {
      expect(chatWireFrame(frame)).toMatchObject({ error: { code: "upgrade_conflict", reason: "gate", message: "Conversation request failed" } });
    }
    expect(chatWireFrame({ t: "result", id: 1, error: { code: "unavailable", reason: "too_many_calls", message: "PRIVATE" } })).toMatchObject({ error: { code: "unavailable", reason: "too_many_calls" } });
    expect(chatWireFrame({ t: "result", id: 1, error: { code: "invalid", reason: "unencodable_response", message: "PRIVATE" } })).toMatchObject({ error: { message: "Conversation request failed" } });
    expect(chatWireFrame({ t: "result", id: 1, error: { code: "aborted", message: "PRIVATE" } })).toMatchObject({ error: { code: "aborted", message: "Conversation request cancelled" } });
  });

  it("delegates link identity-sensitive operations, size accounting and close without replay", () => {
    const receiver = () => {};
    const closed = () => {};
    const calls: unknown[] = [];
    let ended = false;
    const underlying: Link = {
      get closed() { return ended; },
      send(frame) { calls.push(frame); return 17; },
      receive(fn) { expect(fn).toBe(receiver); },
      onClose(fn) { expect(fn).toBe(closed); },
      close(reason) { ended = true; calls.push(reason); },
    };
    const link = chatWireLink(underlying);
    const frame: Frame = { t: "ack", n: 1 };
    expect(link.send(frame)).toBe(17);
    expect(calls[0]).toBe(frame);
    link.receive(receiver);
    link.onClose(closed);
    expect(link.closed).toBe(false);
    link.close("done");
    expect(link.closed).toBe(true);
    expect(calls).toEqual([frame, "done"]);
  });
  it.each(["factory", "resource", "method"] as const)("sanitizes unexpected %s failures before serialization", async (phase) => {
    const privateMessage = "credential=private-secret /private/profile/file";
    const reported: unknown[] = [];
    const frames: string[] = [];
    const server = createHost({ name: "server", self: {}, onError: (error) => reported.push(error) });
    const client = createHost({ name: "client", self: {}, kind: "client", onError: (error) => reported.push(error) });
    const fail = (): never => { throw chatWireError(new Error(privateMessage), (error) => reported.push(error)); };
    server.serve(Failure, (input, _principal, self) => {
      if (input.phase === "factory") fail();
      if (input.phase === "resource") self.resource("failure", { version: 1, open: fail });
      return { variant: "default", fail: async () => fail() };
    });
    const [a, b] = memoryLinkPair();
    const recorded: Link = {
      get closed() { return a.closed; },
      send(frame) { frames.push(JSON.stringify(frame)); return a.send(frame); },
      receive: (listener) => a.receive(listener),
      onClose: (listener) => a.onClose(listener),
      close: (reason) => a.close(reason),
    };
    server.accept(chatWireLink(recorded), { principal: {}, kind: "client" });
    client.connect(b, { principal: {} });
    try {
      if (phase === "method") {
        const ref = await client.get(Failure, { phase });
        await expect(ref.fail()).rejects.toThrow("Conversation request failed");
        ref.release();
      } else {
        await expect(client.get(Failure, { phase })).rejects.toThrow("Conversation request failed");
      }
      expect(frames.join("\n")).not.toContain("private-secret");
      expect(frames.join("\n")).not.toContain("/private/profile");
      expect(reported.some((error) => error instanceof Error && error.message === privateMessage)).toBe(true);
    } finally { await client.close(); await server.close(); }
  });
});
