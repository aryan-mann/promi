import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
const { boundedJson, boundedMachineResult } = await import(new URL("machine.js", pathToFileURL(createRequire(import.meta.url).resolve("@earendil-works/pi-durable/codemode"))).href);

// Pure native helper fixtures, NOT execution/service/privacy acceptance evidence.
describe("maintained native machine JSON bounds (UNRUN)", () => {
  it("never invokes accessors and rejects custom prototypes, sparse/cyclic/non-JSON values", () => {
    let reads = 0;
    const accessor = { done: true, get evidence() { reads++; return "must not execute"; } };
    expect(() => boundedJson(accessor)).toThrow(); expect(reads).toBe(0);
    const cyclic: unknown[] = []; cyclic.push(cyclic);
    for (const evidence of [Object.create({ inherited: true }), new Date(), new Array(2), cyclic, NaN, Infinity, undefined, 1n, Symbol("x")]) {
      expect(() => boundedJson({ evidence })).toThrow();
    }
    const protoKey = JSON.parse('{"done":true,"evidence":{"__proto__":{"leak":true}}}');
    const result = boundedJson(protoKey);
    expect(Object.getPrototypeOf(result.evidence)).toBe(Object.prototype);
    expect(Object.hasOwn(result.evidence, "__proto__")).toBe(true);
    expect(({} as Record<string, unknown>).leak).toBeUndefined();
  });
  it("retains UTF-8 byte, depth, note and exact-shape ceilings", () => {
    expect(boundedMachineResult(true)).toBe(true);
    expect(boundedMachineResult(0.4)).toBe(0.4);
    expect(boundedMachineResult({ progress: 1, note: "Done" })).toEqual({ progress: 1, note: "Done" });
    // Character count is under 8192; encoded JSON byte count is over it.
    expect(() => boundedJson({ evidence: "é".repeat(4100) })).toThrow();
    expect(() => boundedMachineResult({ progress: 1, note: "x".repeat(501) })).toThrow();
    let deep: unknown = null;
    for (let n = 0; n < 34; n++) deep = [deep];
    expect(() => boundedJson({ evidence: deep })).toThrow();
    for (const value of [null, [], -0.01, 1.01, Infinity, NaN, { done: true }, { progress: 1, extra: 1 }]) expect(() => boundedMachineResult(value)).toThrow();
  });
});
