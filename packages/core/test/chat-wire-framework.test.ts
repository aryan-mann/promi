import { describe, expect, it } from "vitest";
import { createHost, hostNamed, memoryLinkPair, method, remote, type Frame, type Link } from "@earendil-works/chord";
import { Type } from "typebox";
import { chatWireLink } from "../src/core/chats/errors.js";

const Request = remote("test.promi.wire-validation", {
  version: 1, input: Type.Object({ session: Type.String() }), host: hostNamed("server"),
  variants: { default: { methods: { run: method(Type.String(), Type.String()) } } },
});

// Corrupt only transport payloads, so the provider's real validation (not the
// consumer's eager validation and not a mock guard) owns the rejection.
describe("framework-owned errors at the chat wire boundary", () => {
  it.each([false, true])("sanitizes snapshot activation failure and keeps the peer usable (throwing reporter: %s)", async (throwingReporter) => {
    const Snapshot = remote("test.promi.snapshot-failure", {
      version: 1, input: Type.Object({ fail: Type.Boolean() }), host: hostNamed("server"),
      variants: { default: { state: { state: Type.String() }, methods: {} } },
    });
    const diagnostic = new Error("PRIVATE-snapshot-path");
    const reported: unknown[] = [];
    const server = createHost({ name: "server", self: {}, onError(error) {
      reported.push(error);
      if (throwingReporter) throw new Error("PRIVATE-reporter-path");
    } });
    const client = createHost({ name: "client", self: {}, kind: "client" });
    server.serve(Snapshot, (input) => ({ variant: "default", state: {
      get value(): string { if (input.fail) throw diagnostic; return "healthy"; },
      subscribe(listener) { listener(this.value); return () => {}; },
      events(listener) { listener({ type: "snap", value: this.value }); return () => {}; },
    } }));
    const [a, b] = memoryLinkPair();
    const frames: Frame[] = [];
    server.accept(chatWireLink({
      get closed() { return a.closed; },
      send(frame) { frames.push(frame); return a.send(frame); },
      receive: (fn) => a.receive(fn), onClose: (fn) => a.onClose(fn), close: (reason) => a.close(reason),
    }), { principal: {}, kind: "client" });
    client.connect(b, { principal: {} });
    try {
      await expect(client.get(Snapshot, { fail: true })).rejects.toThrow("Conversation request failed");
      expect(reported).toEqual([diagnostic]);
      expect(JSON.stringify(frames)).not.toContain("PRIVATE-");
      expect(frames.filter((frame) => frame.t === "gone")).toHaveLength(1);
      expect(frames.some((frame) => frame.t === "shape" || frame.t === "state")).toBe(false);
      const ref = await client.get(Snapshot, { fail: false });
      try { expect(ref.state.value).toBe("healthy"); } finally { ref.release(); }
      expect(a.closed).toBe(false);
    } finally { await client.close(); await server.close(); }
  });
  it("releases partial snapshot feeds and resources, then permits the identical input on both peers", async () => {
    const Snapshot = remote("test.promi.partial-snapshot-failure", {
      version: 1, input: Type.Object({ session: Type.String() }), host: hostNamed("server"),
      variants: { default: { state: { first: Type.String(), second: Type.String() }, methods: {} } },
    });
    const diagnostic = new Error("PRIVATE-lazy-view-resource");
    const reported: unknown[] = [];
    let fail = true;
    let subscriptions = 0;
    let unsubscriptions = 0;
    let opened = 0;
    let closed = 0;
    const server = createHost({ name: "server", self: {}, onError: (error) => { reported.push(error); } });
    const client = createHost({ name: "client", self: {}, kind: "client" });
    const other = createHost({ name: "other", self: {}, kind: "client" });
    server.serve(Snapshot, (_input, _host, self) => {
      const resource = self.resource("view", {
        version: 1,
        open: () => { opened++; return { read: () => { if (fail) throw diagnostic; return "second"; } }; },
        close: () => { closed++; },
      });
      return {
        variant: "default",
        first: {
          get value() { return "first"; },
          subscribe(listener) { listener(this.value); return () => {}; },
          events(listener) {
            subscriptions++;
            listener({ type: "snap", value: this.value });
            return () => { unsubscriptions++; };
          },
        },
        second: {
          get value() { return resource.value.read(); },
          subscribe(listener) { listener(this.value); return () => {}; },
          events(listener) { listener({ type: "snap", value: this.value }); return () => {}; },
        },
      };
    }, { linger: 0 });
    const [a, b] = memoryLinkPair();
    const [c, d] = memoryLinkPair();
    const frames: Frame[] = [];
    server.accept(chatWireLink({
      get closed() { return a.closed; },
      send(frame) { frames.push(frame); return a.send(frame); },
      receive: (fn) => a.receive(fn), onClose: (fn) => a.onClose(fn), close: (reason) => a.close(reason),
    }), { principal: {}, kind: "client" });
    server.accept(chatWireLink(c), { principal: {}, kind: "client" });
    client.connect(b, { principal: {} });
    other.connect(d, { principal: {} });
    try {
      await expect(client.get(Snapshot, { session: "same" })).rejects.toThrow("Conversation request failed");
      expect(reported).toEqual([diagnostic]);
      expect(subscriptions).toBe(1);
      expect(unsubscriptions).toBe(1);
      await expect.poll(() => closed).toBe(1);
      expect(opened).toBe(1);
      expect(frames.filter((frame) => frame.t === "gone")).toHaveLength(1);
      expect(frames.some((frame) => frame.t === "shape" || frame.t === "state")).toBe(false);
      expect(JSON.stringify(frames)).not.toContain("PRIVATE-");
      fail = false;
      const retry = await client.get(Snapshot, { session: "same" });
      try {
        expect(retry.first.value).toBe("first");
        expect(retry.second.value).toBe("second");
        const healthy = await other.get(Snapshot, { session: "same" });
        try { expect(healthy.second.value).toBe("second"); } finally { healthy.release(); }
      } finally { retry.release(); }
      await expect.poll(() => closed).toBe(opened);
      expect(unsubscriptions).toBe(subscriptions);
      expect(reported).toEqual([diagnostic]);
      expect(a.closed).toBe(false);
      expect(c.closed).toBe(false);
    } finally { await client.close(); await other.close(); await server.close(); }
  });
  it.each(["input", "args"] as const)("sanitizes %s and keeps the peer usable", async (phase) => {
    const sentinel = "PRIVATE-resource-principal-input";
    const frames: Frame[] = [];
    let calls = 0;
    let corrupt = true;
    const server = createHost({ name: "server", self: {}, principalKey: () => sentinel });
    const client = createHost({ name: "client", self: {}, kind: "client" });
    server.serve(Request, () => ({ variant: "default", run: (value) => { calls++; return value; } }));
    const [a, b] = memoryLinkPair();
    const record: Link = {
      get closed() { return a.closed; },
      send(frame) { frames.push(frame); return a.send(frame); },
      receive: (fn) => a.receive(fn), onClose: (fn) => a.onClose(fn), close: (reason) => a.close(reason),
    };
    const inject: Link = {
      get closed() { return b.closed; },
      send(frame) {
        if (corrupt && phase === "input" && frame.t === "hold") {
          corrupt = false;
          return b.send({ ...frame, input: { session: { secret: sentinel } } });
        }
        if (corrupt && phase === "args" && frame.t === "call") {
          corrupt = false;
          return b.send({ ...frame, args: { secret: sentinel } });
        }
        return b.send(frame);
      },
      receive: (fn) => b.receive(fn), onClose: (fn) => b.onClose(fn), close: (reason) => b.close(reason),
    };
    server.accept(chatWireLink(record), { principal: {}, kind: "client" });
    client.connect(inject, { principal: {} });
    try {
      if (phase === "input") {
        await expect(client.get(Request, { session: "bad" })).rejects.toMatchObject({ code: "invalid", reason: "input" });
      } else {
        const ref = await client.get(Request, { session: "bad" });
        try { await expect(ref.run("ok")).rejects.toMatchObject({ code: "invalid", reason: "args" }); }
        finally { ref.release(); }
      }
      expect(calls).toBe(0);
      const error = frames.find((frame) => (frame.t === "gone" || frame.t === "result") && frame.error);
      expect(error && "error" in error && error.error?.message).toBe("Invalid conversation request");
      expect(JSON.stringify(frames)).not.toContain(sentinel);
      expect(JSON.stringify(frames)).not.toContain("\\u0000");
      const healthy = await client.get(Request, { session: "healthy" });
      try { await expect(healthy.run("ok")).resolves.toBe("ok"); }
      finally { healthy.release(); }
      expect(calls).toBe(1);
      expect(a.closed).toBe(false);
    } finally { await client.close(); await server.close(); }
  });

  it("keeps the schema detail of an invalid state snapshot in the server log, not on the wire", async () => {
    const Snapshot = remote("test.promi.invalid-state", {
      version: 1, input: Type.Object({}), host: hostNamed("server"),
      variants: { default: { state: { state: Type.Object({ id: Type.String({ maxLength: 4 }) }) }, methods: {} } },
    });
    const value = { id: "PRIVATE-too-long" };
    const reported: unknown[] = [];
    const server = createHost({ name: "server", self: {} });
    const client = createHost({ name: "client", self: {}, kind: "client" });
    server.serve(Snapshot, () => ({ variant: "default", state: {
      get value() { return value; },
      subscribe(listener) { listener(value); return () => {}; },
      events(listener) { listener({ type: "snap", value }); return () => {}; },
    } }));
    const [a, b] = memoryLinkPair();
    const frames: Frame[] = [];
    server.accept(chatWireLink({
      get closed() { return a.closed; },
      send(frame) { frames.push(frame); return a.send(frame); },
      receive: (fn) => a.receive(fn), onClose: (fn) => a.onClose(fn), close: (reason) => a.close(reason),
    }, (error) => reported.push(error)), { principal: {}, kind: "client" });
    client.connect(b, { principal: {} });
    try {
      await client.get(Snapshot, {}).then((ref) => ref.release(), () => undefined);
      const sent = frames.find((frame) => frame.t === "state" && frame.error);
      expect(sent && "error" in sent && sent.error).toMatchObject({ code: "invalid", reason: "state", message: "Invalid conversation request" });
      expect(JSON.stringify(frames)).not.toContain("maxLength");
      expect(reported).toHaveLength(1);
      expect(String((reported[0] as Error).message)).toMatch(/invalid\/state.*\/id/);
    } finally { await client.close(); await server.close(); }
  });
});
