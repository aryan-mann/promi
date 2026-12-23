import { afterEach, describe, expect, it } from "vitest";
import { createHost, memoryLinkPair, type Ctx, type Frame, type Link } from "@earendil-works/chord";
import {
  Chat, Presentation, PresentationSnapshotSchema, SessionSnapshotSchema,
  type PresentationSnapshot, type SessionSnapshot, type SelectionResult,
} from "@promi/protocol";
import { ChatClient, type ChatSession } from "./chat.js";

async function waitForRevision(view: ChatSession, revision: number): Promise<void> {
  if (view.state.snapshot.revision >= revision) return;
  await new Promise<void>((resolve) => {
    const unsubscribe = view.subscribe((state) => {
      if (state.snapshot.revision < revision) return;
      unsubscribe();
      resolve();
    });
  });
}

function snapshot(id: string): SessionSnapshot {
  return {
    id, cwd: "/scratch", createdAt: 1, updatedAt: 1, phase: "idle",
    model: { provider: "test", id: "test" }, thinkingLevel: "off", revision: 0,
    transcript: [
      { id: "one", role: "user", timestamp: 1, content: [{ type: "text", text: "unchanged" }] },
      { id: "two", role: "user", timestamp: 2, content: [{ type: "text", text: "before" }] },
    ], pendingWork: [],
  };
}
function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

/** Real Chord hosts/refs and delta transport; only the product service is a deterministic fixture. */
function fixture(serverId = "server-one") {
  const host = createHost({ name: "server", self: { kind: "host" } });
  const [browser, server] = memoryLinkPair();
  let delayState = false;
  const pending: Frame[] = [];
  const link: Link = {
    get closed() { return server.closed; },
    send(frame) {
      if (delayState && frame.t === "state" && frame.as === "ops") { pending.push(frame); return 0; }
      return server.send(frame);
    },
    receive: (handler) => server.receive(handler), onClose: (handler) => server.onClose(handler),
    close: (reason) => server.close(reason),
  };
  let current: PresentationSnapshot = { serverId, revision: 0, attachment: null };
  let publish = async (_sessionId: string): Promise<SelectionResult> => { throw new Error("Not hydrated"); };
  let beforeSelect = async (_ctx: Ctx) => {};
  let attachCount = 0;
  let createCount = 0;
  let detachCount = 0;
  let submitCount = 0;
  let badIdentity = false;
  const updates = new Map<string, (value: SessionSnapshot) => Promise<void>>();
  host.serve(Presentation, (_input, _principal, self) => {
    const state = self.state("state", PresentationSnapshotSchema, current);
    const move = (sessionId: string, ctx: Ctx): SelectionResult => {
      current = {
        serverId, revision: current.revision + 1,
        attachment: { serverId, sessionId, attachmentId: `attachment-${current.revision + 1}` },
      };
      state.replace(ctx, current, { diff: true });
      if (!current.attachment) throw new Error("Fixture invariant");
      return { revision: current.revision, attachment: current.attachment };
    };
    publish = (id) => host.root((ctx) => move(id, ctx));
    return {
      variant: "default", state,
      list: async () => [],
      attach: async ({ sessionId }, ctx) => {
        attachCount++;
        await beforeSelect(ctx);
        ctx.signal.throwIfAborted();
        return move(sessionId, ctx);
      },
      create: async (_options, ctx) => { createCount++; return move("created", ctx); },
      detach: async ({ attachmentId }, ctx) => {
        detachCount++;
        if (attachmentId !== current.attachment?.attachmentId) throw new Error("Stale detach");
        current = { serverId, revision: current.revision + 1, attachment: null };
        state.replace(ctx, current, { diff: true });
      },
    };
  });
  host.serve(Chat, ({ sessionId, attachmentId }, _principal, self) => {
    if (attachmentId !== current.attachment?.attachmentId) throw new Error("Stale attachment");
    const state = self.state("state", SessionSnapshotSchema, snapshot(badIdentity ? "wrong-chat" : sessionId));
    updates.set(sessionId, (value) => host.root((ctx) => state.replace(ctx, value, { diff: true })));
    return {
      variant: "default", state,
      submit: async () => { submitCount++; }, steer: async () => {}, abort: async () => {},
      setModel: async () => {}, setThinking: async () => {}, setModelEffort: async () => {},
    };
  });
  host.accept(link, { kind: "client", principal: { kind: "browser" } });
  const client = new ChatClient({ serverId: "server-one", transport: async () => browser });
  cleanups.push(async () => { await client.dispose(); await host.close(); });
  return {
    client, browser,
    connect: () => client.connect(),
    move: async (id: string) => {
      const result = await publish(id);
      if (client.attachment?.attachmentId !== result.attachment.attachmentId) {
        await new Promise<void>((resolve) => {
          const unsubscribe = client.onAttachmentChange((attachment) => {
            if (attachment?.attachmentId !== result.attachment.attachmentId) return;
            unsubscribe();
            resolve();
          });
        });
      }
      return result;
    },
    update: async (id: string, value: SessionSnapshot) => {
      const update = updates.get(id);
      if (!update) throw new Error("Chat not hydrated");
      await update(value);
    },
    delay() { delayState = true; },
    async flush() {
      delayState = false;
      for (const frame of pending.splice(0)) server.send(frame);
      // A subsequent result is a FIFO barrier behind the released state frames.
      await client.listSessions();
    },
    blockSelect(fn: (ctx: Ctx) => Promise<void>) { beforeSelect = fn; },
    invalidIdentity() { badIdentity = true; },
    get counts() { return { attachCount, createCount, detachCount, submitCount }; },
  };
}

describe("Chord conversation facade", () => {
  it("shares one view when selection and attachment following hydrate concurrently", async () => {
    const f = fixture();
    await f.connect();
    let following: Promise<ChatSession> | undefined;
    f.client.onAttachmentChange((attachment) => {
      if (attachment) following = f.client.adoptAttachment(attachment.attachmentId);
    });
    const selected = await f.client.select("chat");
    expect(following).toBeDefined();
    const adopted = await following;
    expect(adopted).toBe(selected);
    await selected.submit("still usable");
    expect(f.counts.submitCount).toBe(1);
    const next = snapshot("chat");
    next.revision = 1;
    await f.update("chat", next);
    await waitForRevision(selected, 1);
    f.browser.close();
    expect(selected.state.attached).toBe(false);
  });

  it("verifies the captured server identity before admitting mutations", async () => {
    const f = fixture("different-server");
    await expect(f.connect()).rejects.toThrow("server changed");
    await expect(f.client.select({})).rejects.toThrow();
    expect(f.counts.createCount).toBe(0);
  });

  it("uses selection results ahead of delayed state and never rolls back to older revisions", async () => {
    const f = fixture();
    await f.connect();
    const seen: Array<string | null> = [];
    f.client.onAttachmentChange((attachment) => seen.push(attachment?.sessionId ?? null));
    f.delay();
    const first = await f.client.select("first");
    const second = await f.client.select("second");
    expect(second.attached).toBe(true);
    expect(first.attached).toBe(false);
    await f.flush();
    expect(f.client.attachment?.sessionId).toBe("second");
    expect(seen).toEqual(["first", "second"]);
    await first.dispose();
    expect(f.counts.detachCount).toBe(0);
    expect(second.attached).toBe(true);
  });

  it("adopts a native movement without selecting again or letting the old view detach it", async () => {
    const f = fixture();
    await f.connect();
    const source = await f.client.select("source");
    const target = await f.move("native-target");
    const adopted = await f.client.adoptAttachment(target.attachment.attachmentId);
    expect(adopted.id).toBe("native-target");
    expect(f.counts.attachCount).toBe(1);
    await source.dispose();
    expect(f.counts.detachCount).toBe(0);
    expect(source.state.snapshot.id).toBe("source");
    await expect(source.submit("stale")).rejects.toThrow("detached");
  });

  it("admits independent selections, aborts pending ingress on disconnect, and never reconnects itself", async () => {
    const f = fixture();
    await expect(f.client.select("loading")).rejects.toThrow("Not connected");
    await f.connect();
    const entered = deferred();
    const gate = deferred();
    f.blockSelect(async () => { entered.resolve(); await gate.promise; });
    const first = f.client.select("first");
    const firstRejected = expect(first).rejects.toThrow();
    const second = f.client.select("second");
    const secondRejected = expect(second).rejects.toThrow();
    await entered.promise;
    await f.client.listSessions();
    expect(f.counts.attachCount).toBe(2);
    f.browser.close("test disconnect");
    gate.resolve();
    await Promise.all([firstRejected, secondRejected]);
    expect(f.client.connected).toBe(false);
    await expect(f.client.connect()).rejects.toThrow("new client");
    expect(f.counts.attachCount).toBe(2);
    expect(f.client.selecting).toBe(false);
  });

  it("does not suppress native attachment following while an older selection is still settling", async () => {
    const f = fixture();
    await f.connect();
    const entered = deferred();
    const gate = deferred();
    f.blockSelect(async () => { entered.resolve(); await gate.promise; });
    const slow = f.client.select("slow");
    const rejected = expect(slow).rejects.toThrow();
    await entered.promise;
    f.blockSelect(async () => {});
    await f.client.select("latest");
    expect(f.client.selecting).toBe(false);
    const native = await f.move("native");
    const adopted = await f.client.adoptAttachment(native.attachment.attachmentId);
    expect(adopted.attached).toBe(true);
    f.browser.close("end fixture");
    gate.resolve();
    await rejected;
  });

  it("preserves unchanged row identity and detached snapshots while refusing stale mutations", async () => {
    const f = fixture();
    await f.connect();
    const view = await f.client.select("chat");
    const before = view.state.snapshot;
    const next = snapshot("chat");
    next.revision = 1;
    next.transcript[1] = { id: "two", role: "user", timestamp: 2, content: [{ type: "text", text: "after" }] };
    await f.update("chat", next);
    await waitForRevision(view, 1);
    expect(view.state.transcript[0]).toBe(before.transcript[0]);
    expect(view.state.transcript[1]).not.toBe(before.transcript[1]);
    const cached = view.state.snapshot;
    f.browser.close();
    expect(view.state.attached).toBe(false);
    expect(view.state.snapshot).toBe(cached);
    await expect(view.submit("never send")).rejects.toThrow("detached");
    expect(f.counts.submitCount).toBe(0);
  });

  it("validates actual snapshot identity instead of accepting a schema-valid wrong conversation", async () => {
    const f = fixture();
    await f.connect();
    f.invalidIdentity();
    await expect(f.client.select("expected-chat")).rejects.toThrow("identity mismatch");
  });
});
