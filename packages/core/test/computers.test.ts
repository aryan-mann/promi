import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComputerBackendRequest, ComputerOpen, ComputerTarget } from "@promi/protocol";
import { ComputerBroker, COMPUTER_LEASE_MS, type ComputerActor } from "../src/core/system/contributions/computers.js";
import type { PluginComputerProvider } from "../src/core/system/plugins/contributions.js";

const target: ComputerTarget = { id: "screen", deviceId: "paired-device", displayId: "display", label: "Test screen", width: 100, height: 100, generation: "geometry-1" };
const provider: PluginComputerProvider = {
  public: { plugin: "fixture", id: "driver", label: "Fixture", description: "Fake computer only", protocolVersion: 1, capabilities: ["stream", "observe", "input"], generation: "a".repeat(64) },
  label: "Fixture", pluginName: "Fixture", packageSource: "/fixture/package", tool: "fixture_driver",
};
const png = "iVBORw0KGgoAAAANSUhEUgAAAGQAAABkCAIAAAD/gAIDAAAAtUlEQVR4nO3QQQkAIADAQKMZzWhGs4IfGcLBAowbc21dNvKDj4IFC1YeLFiw8mDBgpUHCxasPFiwYOXBggUrDxYsWHmwYMHKgwULVh4sWLDyYMGClQcLFqw8WLBg5cGCBSsPFixYebBgwcqDBQtWHixYsPJgwYKVBwsWrDxYsGDlwYIFKw8WLFh5sGDByoMFC1YeLFiw8mDBgpUHCxasPFiwYOXBggUrDxYsWHmwYMHKgwXrTQe+Uptnwdj5uwAAAABJRU5ErkJggg==";
const brokers: ComputerBroker[] = [];
afterEach(() => { for (const broker of brokers.splice(0)) broker.dispose(); vi.useRealTimers(); });
function fixture() {
  let now = 1_000_000;
  let model = "fixture/model-a";
  let current: PluginComputerProvider[] = [provider];
  const callers = new Map([
    [provider.packageSource, { plugin: "fixture", label: "Fixture", generation: "a" }],
    ["/fixture/requester", { plugin: "requester", label: "Requester", generation: "b" }],
  ]);
  const confirm = vi.fn(async (_chat: string, _request: ComputerOpen, _actor: ComputerActor, _signal: AbortSignal, _command?: import("@promi/protocol").ComputerCommand) => true);
  const run = vi.fn(async (_chatId: string, _provider: PluginComputerProvider, request: ComputerBackendRequest, _signal: AbortSignal): Promise<unknown> => {
    switch (request.operation) {
      case "targets": return { targets: [target] };
      case "open": return request.session;
      case "status": return { operation: "status", session: request.session };
      case "close": return { operation: "close", closed: true };
      case "signal": return { operation: "signal", signal: { type: "answer", sdp: "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n" } };
      case "input": return { operation: "input", accepted: true };
      case "observe": return { operation: "observe", observation: { id: randomUUID(), capturedAt: now, target, mimeType: "image/png", data: png } };
    }
  });
  const broker = new ComputerBroker({ providers: () => current, caller: (source) => callers.get(source), confirm, run, now: () => now, context: () => model });
  brokers.push(broker);
  const request = (scopes: ComputerOpen["scopes"]): ComputerOpen => ({ plugin: "fixture", provider: "driver", target, scopes, purpose: "Test approved access" });
  return { broker, run, confirm, request, tick: (ms: number) => { now += ms; }, change: () => { current = []; }, changeModel: () => { model = "fixture/model-b"; }, disableCaller: (source: string) => { callers.delete(source); } };
}
const signal = () => new AbortController().signal;
const input = (sequence = 1) => ({ operation: "input" as const, sequence, generation: target.generation, input: { kind: "pointer" as const, action: "down" as const, x: 20, y: 30, button: "left" as const } });

describe("computer permission and controller broker (fake adapters only)", () => {
  it("discovers metadata without executing a driver and refuses denied permission", async () => {
    const f = fixture();
    expect(f.broker.providers()).toEqual([provider.public]);
    const offered = f.broker.providers()[0];
    if (!offered) throw new Error("No fake provider");
    offered.capabilities.splice(0);
    expect(f.broker.providers()).toEqual([provider.public]);
    expect(f.run).not.toHaveBeenCalled();
    f.confirm.mockResolvedValue(false);
    await expect(f.broker.open("chat", f.request(["view"]), { kind: "human" }, signal())).rejects.toThrow(/approved/);
    expect(f.run.mock.calls.every((call) => call[2].operation === "targets")).toBe(true);
  });

  it("keeps human viewing separate from observation, input and other callers", async () => {
    const f = fixture();
    const opened = await f.broker.open("chat", f.request(["view"]), { kind: "human" }, signal());
    await expect(f.broker.callHuman("other", opened.session.id, opened.accessToken, { operation: "status" }, signal())).rejects.toThrow();
    await expect(f.broker.callHuman("chat", opened.session.id, "wrong", { operation: "status" }, signal())).rejects.toThrow();
    await expect(f.broker.callAgent("chat", provider.packageSource, opened.session.id, { operation: "observe" }, signal())).rejects.toThrow();
    await expect(f.broker.callHuman("chat", opened.session.id, opened.accessToken, { operation: "observe" }, signal())).rejects.toThrow();
    await expect(f.broker.callHuman("chat", opened.session.id, opened.accessToken, input(), signal())).rejects.toThrow();
    expect((await f.broker.callHuman("chat", opened.session.id, opened.accessToken, { operation: "status" }, signal())).operation).toBe("status");
  });

  it("refuses actor mixing and a source that does not own the requested adapter", async () => {
    const f = fixture();
    await expect(f.broker.open("chat", f.request(["view", "agent-input"]), { kind: "human" }, signal())).rejects.toThrow();
    await expect(f.broker.open("chat", f.request(["agent-observe"]), { kind: "agent", source: "/another/source" }, signal())).rejects.toThrow();
    expect(f.confirm).not.toHaveBeenCalled();
  });

  it("composes an approved requesting plugin with another backend without transferring its caller authority", async () => {
    const f = fixture();
    const opened = await f.broker.open("chat", f.request(["agent-observe"]), { kind: "agent", source: "/fixture/requester" }, signal());
    expect(f.confirm.mock.calls[0]?.[2]).toEqual({ kind: "agent", source: "/fixture/requester" });
    expect(f.run.mock.calls.find((call) => call[2].operation === "open")?.[1].packageSource).toBe(provider.packageSource);
    await expect(f.broker.callAgent("chat", provider.packageSource, opened.session.id, { operation: "observe" }, signal())).rejects.toThrow();
    expect((await f.broker.callAgent("chat", "/fixture/requester", opened.session.id, { operation: "observe" }, signal())).operation).toBe("observe");
    f.disableCaller("/fixture/requester");
    f.broker.reconcile();
    expect(f.broker.sessions("chat").filter((item) => item.phase === "active")).toEqual([]);
  });

  it("serializes one controller per device and refuses replay and stale geometry", async () => {
    const f = fixture();
    const opened = await f.broker.open("chat", f.request(["view", "human-input"]), { kind: "human" }, signal());
    await expect(f.broker.open("other", f.request(["agent-observe", "agent-input"]), { kind: "agent", source: provider.packageSource }, signal())).rejects.toThrow(/already controls/);
    await expect(f.broker.callHuman("chat", opened.session.id, opened.accessToken, { ...input(), generation: "old" }, signal())).rejects.toThrow();
    await expect(f.broker.callHuman("chat", opened.session.id, opened.accessToken, { ...input(), input: { ...input().input, x: 100 } }, signal())).rejects.toThrow();
    await f.broker.callHuman("chat", opened.session.id, opened.accessToken, input(), signal());
    await expect(f.broker.callHuman("chat", opened.session.id, opened.accessToken, input(), signal())).rejects.toThrow();
    expect(f.run.mock.calls.filter((call) => call[2].operation === "input")).toHaveLength(1);
  });

  it("requires a fresh agent observation and consumes it after one action", async () => {
    const f = fixture();
    const opened = await f.broker.open("chat", f.request(["agent-observe", "agent-input"]), { kind: "agent", source: provider.packageSource }, signal());
    await expect(f.broker.callAgent("chat", provider.packageSource, opened.session.id, input(), signal())).rejects.toThrow();
    const result = await f.broker.callAgent("chat", provider.packageSource, opened.session.id, { operation: "observe" }, signal());
    if (result.operation !== "observe") throw new Error("Expected observation");
    await f.broker.callAgent("chat", provider.packageSource, opened.session.id, { ...input(), observationId: result.observation.id }, signal());
    await expect(f.broker.callAgent("chat", provider.packageSource, opened.session.id, { ...input(2), observationId: result.observation.id }, signal())).rejects.toThrow();
  });

  it("ends authority before cleanup and cannot extend the hard expiry by heartbeats", async () => {
    const f = fixture();
    const opened = await f.broker.open("chat", f.request(["view", "human-input"]), { kind: "human" }, signal());
    for (let i = 0; i < 6; i++) {
      f.tick(9000);
      await f.broker.callHuman("chat", opened.session.id, opened.accessToken, { operation: "status" }, signal());
    }
    f.tick(COMPUTER_LEASE_MS - 54_000);
    f.broker.reconcile();
    expect(f.broker.sessions("chat").filter((item) => item.phase === "active")).toEqual([]);
    await f.broker.waitForStops();
    await expect(f.broker.callHuman("chat", opened.session.id, opened.accessToken, input(), signal())).rejects.toThrow();
    expect(f.run.mock.calls.some((call) => call[2].operation === "close")).toBe(true);
  });

  it("revokes on a lost heartbeat, provider disable, chat close and model change", async () => {
    const idle = fixture();
    await idle.broker.open("chat", idle.request(["view"]), { kind: "human" }, signal());
    idle.tick(10_000);
    expect(idle.broker.sessions("chat").filter((item) => item.phase === "active")).toEqual([]);
    const disabled = fixture();
    await disabled.broker.open("chat", disabled.request(["view"]), { kind: "human" }, signal());
    disabled.change();
    expect(disabled.broker.sessions("chat").filter((item) => item.phase === "active")).toEqual([]);
    const agent = fixture();
    await agent.broker.open("chat", agent.request(["agent-observe"]), { kind: "agent", source: provider.packageSource }, signal());
    agent.changeModel();
    expect(agent.broker.sessions("chat").filter((item) => item.phase === "active")).toEqual([]);
  });

  it("revokes an uncertain action rather than retrying it", async () => {
    const f = fixture();
    const opened = await f.broker.open("chat", f.request(["human-input"]), { kind: "human" }, signal());
    f.run.mockRejectedValueOnce(new Error("delivery unknown"));
    await expect(f.broker.callHuman("chat", opened.session.id, opened.accessToken, input(), signal())).rejects.toThrow();
    await f.broker.waitForStops();
    expect(f.broker.sessions("chat")).toEqual([]);
    await expect(f.broker.callHuman("chat", opened.session.id, opened.accessToken, input(), signal())).rejects.toThrow();
  });

  it("rejects changed driver scope after approval", async () => {
    const f = fixture();
    const original = f.run.getMockImplementation();
    if (!original) throw new Error("No fake implementation");
    f.run.mockImplementation(async (...args) => args[2].operation === "open"
      ? { ...args[2].session, scopes: ["view", "human-input"] } : original(...args));
    await expect(f.broker.open("chat", f.request(["view"]), { kind: "human" }, signal())).rejects.toThrow();
    await f.broker.waitForStops();
    expect(f.broker.sessions("chat")).toEqual([]);
  });

  it("refuses forged target metadata before showing consent", async () => {
    const f = fixture();
    await expect(f.broker.open("chat", { ...f.request(["view"]), target: { ...target, deviceId: "forged" } }, { kind: "human" }, signal())).rejects.toThrow();
    expect(f.confirm).not.toHaveBeenCalled();
    expect(f.run.mock.calls.some((call) => call[2].operation === "open")).toBe(false);
  });

  it("binds the initial agent consent to the model before the approval wait", async () => {
    const f = fixture();
    f.confirm.mockImplementationOnce(async () => { f.changeModel(); return true; });
    await expect(f.broker.open("chat", f.request(["agent-observe"]), { kind: "agent", source: provider.packageSource }, signal())).rejects.toThrow();
    expect(f.run.mock.calls.some((call) => call[2].operation === "open")).toBe(false);
  });

  it("returns copies rather than mutable authority objects", async () => {
    const f = fixture();
    const opened = await f.broker.open("chat", f.request(["view"]), { kind: "human" }, signal());
    opened.session.scopes.push("human-input");
    opened.session.expiresAt += 999999;
    await expect(f.broker.callHuman("chat", opened.session.id, opened.accessToken, input(), signal())).rejects.toThrow();
    expect(f.broker.sessions("chat")[0]?.session.scopes).toEqual(["view"]);
  });

  it("refuses an image whose encoded pixel dimensions disagree with its declared coordinate space", async () => {
    const f = fixture();
    const opened = await f.broker.open("chat", f.request(["agent-observe"]), { kind: "agent", source: provider.packageSource }, signal());
    f.run.mockResolvedValueOnce({ operation: "observe", observation: { id: randomUUID(), target, capturedAt: 1_000_000,
      mimeType: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVNsAAAAASUVORK5CYII=" } });
    await expect(f.broker.callAgent("chat", provider.packageSource, opened.session.id, { operation: "observe" }, signal())).rejects.toThrow();
    expect(f.broker.sessions("chat").filter((item) => item.phase === "active")).toEqual([]);
  });

  it("shows the exact agent input in its separate approval", async () => {
    const f = fixture();
    const opened = await f.broker.open("chat", f.request(["agent-observe", "agent-input"]), { kind: "agent", source: provider.packageSource }, signal());
    const observed = await f.broker.callAgent("chat", provider.packageSource, opened.session.id, { operation: "observe" }, signal());
    if (observed.operation !== "observe") throw new Error("No fake observation");
    const command = { ...input(), observationId: observed.observation.id };
    await f.broker.callAgent("chat", provider.packageSource, opened.session.id, command, signal());
    expect(f.confirm.mock.calls.at(-1)?.[4]).toEqual(command);
  });

  it("serializes status behind input and retains the device reservation until cleanup acknowledges", async () => {
    const f = fixture();
    const opened = await f.broker.open("chat", f.request(["human-input"]), { kind: "human" }, signal());
    let finish: ((value: unknown) => void) | undefined;
    const original = f.run.getMockImplementation();
    if (!original) throw new Error("No fake implementation");
    f.run.mockImplementation((...args) => args[2].operation === "input" ? new Promise((resolve) => { finish = resolve; }) : original(...args));
    const action = f.broker.callHuman("chat", opened.session.id, opened.accessToken, input(), signal());
    const failed = expect(action).rejects.toThrow();
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    const status = f.broker.callHuman("chat", opened.session.id, opened.accessToken, { operation: "status" }, signal());
    const failedStatus = expect(status).rejects.toThrow();
    expect(f.run.mock.calls.some((call) => call[2].operation === "status")).toBe(false);
    f.broker.stop("chat", opened.session.id);
    await expect(f.broker.open("other", f.request(["human-input"]), { kind: "human" }, signal())).rejects.toThrow(/stopped cleanly|already controls/);
    expect(f.run.mock.calls.some((call) => call[2].operation === "close")).toBe(false);
    finish?.({ operation: "input", accepted: true });
    await failed; await failedStatus; await f.broker.waitForStops();
    expect(f.run.mock.calls.some((call) => call[2].operation === "close")).toBe(true);
    await expect(f.broker.open("other", f.request(["human-input"]), { kind: "human" }, signal())).resolves.toBeDefined();
  });

  it("reports an unconfirmed stop and quarantines reuse when the driver does not acknowledge cleanup", async () => {
    const f = fixture();
    const opened = await f.broker.open("chat", f.request(["view", "human-input"]), { kind: "human" }, signal());
    const original = f.run.getMockImplementation();
    if (!original) throw new Error("No fake implementation");
    f.run.mockImplementation((...args) => args[2].operation === "close" ? Promise.resolve({ operation: "close", closed: false }) : original(...args));
    f.broker.stop("chat", opened.session.id);
    await f.broker.waitForStops();
    expect(f.broker.sessions("chat")[0]?.phase).toBe("stop-unconfirmed");
    await expect(f.broker.callHuman("chat", opened.session.id, opened.accessToken, input(), signal())).rejects.toThrow();
    await expect(f.broker.open("chat", f.request(["view"]), { kind: "human" }, signal())).rejects.toThrow(/stopped cleanly/);
  });

  it("ignores a result arriving after a safety stop", async () => {
    const f = fixture();
    const opened = await f.broker.open("chat", f.request(["view"]), { kind: "human" }, signal());
    let finish: ((value: unknown) => void) | undefined;
    f.run.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const result = f.broker.callHuman("chat", opened.session.id, opened.accessToken, { operation: "signal", signal: { type: "offer", sdp: "v=0" } }, signal());
    const failure = expect(result).rejects.toThrow();
    await vi.waitFor(() => { expect(finish).toBeTypeOf("function"); });
    f.broker.stop("chat", opened.session.id);
    finish?.({ operation: "signal", signal: { type: "answer", sdp: "v=0" } });
    await failure;
    await f.broker.waitForStops();
    expect(f.broker.sessions("chat")).toEqual([]);
  });
});
