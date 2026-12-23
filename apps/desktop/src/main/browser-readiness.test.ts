import { expect, it } from "vitest";
import { createCoreReadinessReader } from "../../scripts/lifecycle-process.mjs";

const envelope = {
  type: "promi-core-ready", httpOrigin: "http://127.0.0.1:1234/", webSocketUrl: "ws://127.0.0.1:1234/pi",
  serverId: "fixture", token: "x".repeat(64),
};

it("accepts a split readiness line after unrelated diagnostics and exposes only the connection", () => {
  const read = createCoreReadinessReader();
  const line = JSON.stringify(envelope);
  expect(read(`diagnostic\nnull\n{}\n${line.slice(0, 17)}`)).toBeUndefined();
  expect(read(line.slice(17))).toBeUndefined();
  const { type: _type, ...connection } = envelope;
  expect(read("\n")).toEqual({ ...connection, httpOrigin: "http://127.0.0.1:1234" });
});

it("rejects a malformed readiness claim before a later valid line with a fixed diagnostic", () => {
  for (const invalid of [
    { lifecycleKey: "unexpected" }, { token: "short" }, { serverId: "" },
    { httpOrigin: "http://127.0.0.1:1234/path" }, { httpOrigin: "http://user@127.0.0.1:1234" },
    { webSocketUrl: "ws://127.0.0.1:4321/pi" }, { webSocketUrl: "ws://127.0.0.1:1234/pi?extra" },
  ]) {
    const read = createCoreReadinessReader();
    expect(() => read(`${JSON.stringify({ ...envelope, ...invalid })}\n${JSON.stringify(envelope)}\n`))
      .toThrow(/^Invalid readiness envelope$/);
  }
});

it("bounds incomplete readiness output across chunks", () => {
  const read = createCoreReadinessReader();
  expect(read("x".repeat(16_384))).toBeUndefined();
  expect(() => read("x")).toThrow(/^Oversized readiness envelope$/);
});
