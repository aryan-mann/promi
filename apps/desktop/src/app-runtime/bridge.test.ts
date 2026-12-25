import { afterEach, describe, expect, it } from "vitest";

import { createToolBridge } from "./bridge.js";

const channels: MessageChannel[] = [];
function channel() {
  const pair = new MessageChannel();
  channels.push(pair);
  return pair;
}
afterEach(() => {
  for (const { port1, port2 } of channels.splice(0)) {
    port1.close();
    port2.close();
  }
});

const connection = { type: "promi:runtime-connect" };
const click = { isTrusted: true, eventPhase: 2 };

describe("sandbox tool port", () => {
  it("accepts only the first parent port and sends at most one declared request during a trusted click", async () => {
    const { port1: parent, port2: other } = channel();
    const { port1, port2 } = channel();
    const { activate, connect, runtime: { callTool } } = createToolBridge(parent, ["lookup"]);
    const message = { source: parent, data: connection, ports: [port1] };
    expect(connect({ ...message, source: other })).toBe(false);
    expect(connect({ ...message, data: { type: "other" } })).toBe(false);
    expect(connect({ ...message, ports: [] })).toBe(false);
    activate(click);
    await expect(callTool("lookup")).rejects.toThrow("unavailable");
    expect(connect(message)).toBe(true);
    expect(connect({ ...message, ports: [other] })).toBe(false);

    const sent = new Promise<unknown>(resolve => { port2.onmessage = event => resolve(event.data); });
    await expect(callTool("lookup")).rejects.toThrow("button click");
    activate({ ...click, isTrusted: false });
    await expect(callTool("lookup")).rejects.toThrow("button click");
    activate({ ...click, eventPhase: 0 });
    await expect(callTool("lookup")).rejects.toThrow("button click");
    activate(click);
    await expect(callTool("write")).rejects.toThrow("Undeclared");
    activate(click);
    const result = callTool("lookup", { query: "today" });
    await expect(callTool("lookup")).rejects.toThrow("button click");
    expect(await sent).toEqual({ id: "1", name: "lookup", args: { query: "today" } });
    port2.postMessage({ id: "1", ok: true, value: false });
    await expect(result).resolves.toBe(false);
  });

  it("fails pending work on disconnect without reopening or replaying the port", async () => {
    const { port1, port2 } = channel();
    const { connect, activate, runtime } = createToolBridge(port2, ["lookup"]);
    const message = { source: port2, ports: [port1], data: connection };
    connect(message);
    activate(click);
    const result = runtime.callTool("lookup");
    port2.close();
    await expect(result).rejects.toThrow("check the outcome");
    expect(connect(message)).toBe(false);
    activate(click);
    await expect(runtime.callTool("lookup")).rejects.toThrow("unavailable");
  });

  it("correlates replies by id, ignores duplicates and rejects a denied call", async () => {
    const { port1, port2 } = channel();
    const { connect, activate, runtime } = createToolBridge(port2, ["lookup"]);
    connect({ source: port2, ports: [port1], data: connection });
    activate(click);
    const first = runtime.callTool("lookup");
    activate(click);
    const second = runtime.callTool("lookup");
    port2.postMessage({ id: "2", ok: true, value: { summary: "second" } });
    port2.postMessage({ id: "2", ok: true, value: "duplicate" });
    port2.postMessage({ id: "1", ok: false, error: "Denied" });
    await expect(second).resolves.toEqual({ summary: "second" });
    await expect(first).rejects.toThrow("Denied");
  });
});
