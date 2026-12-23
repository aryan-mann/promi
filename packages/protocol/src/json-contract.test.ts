import { describe, expect, it } from "vitest";
import { Type } from "typebox";
import { Compile } from "typebox/compile";
import { Value } from "typebox/value";
import { z } from "zod";
import { SessionSnapshotSchema, chatSnapshotSchema } from "./chat.js";
import { sessionTrajectorySchema } from "./core.js";
import { JsonValueSchema, SessionHistoryItemSchema, sessionHistoryItemSchema } from "./transcript.js";

function nest(value: unknown, depth: number): unknown {
  let result = value;
  for (let level = 0; level < depth; level++) result = { value: [result] };
  return result;
}

const toolBase = {
  id: "m-1", timestamp: 1, role: "tool", toolName: "test", toolCallId: "call",
  status: "complete", isError: false, content: [],
};

describe("recursive JSON schema and inferred transcript values", () => {
  it("publishes a real self-contained JSON schema, not a private checker or type assertion", () => {
    expect(Type.IsJson(JsonValueSchema)).toBe(true);
    expect(Type.IsCyclic(JsonValueSchema)).toBe(true);
    const wireSchema = z.record(z.string(), z.json()).parse(JSON.parse(JSON.stringify(JsonValueSchema)));
    const compiled = Compile(JsonValueSchema);
    const wireCompiled = Compile(wireSchema);
    for (const depth of [0, 1, 3, 8, 16, 32, 64]) {
      for (const leaf of [null, true, 12, "text", { "line\nbreak": [null, false] }]) {
        const value = nest(leaf, depth);
        expect(Value.Check(JsonValueSchema, value)).toBe(true);
        expect(compiled.Check(value)).toBe(true);
        expect(wireCompiled.Check(value)).toBe(true);
      }
      for (const leaf of [() => undefined, undefined, 1n, NaN, Infinity]) {
        const value = nest(leaf, depth);
        expect(Value.Check(JsonValueSchema, value)).toBe(false);
        expect(compiled.Check(value)).toBe(false);
        expect(wireCompiled.Check(value)).toBe(false);
      }
    }
  });

  it("validates every object key, including newline keys, after contract serialization", () => {
    const compiled = Compile(JsonValueSchema);
    const wireSchema = z.record(z.string(), z.json()).parse(JSON.parse(JSON.stringify(JsonValueSchema)));
    const wireCompiled = Compile(wireSchema);
    for (const key of ["", "normal", "line\nbreak", "\r\n", "__proto__"]) {
      for (const value of [undefined, () => 1, 1n]) {
        const input = { [key]: value };
        expect(Value.Check(JsonValueSchema, input)).toBe(false);
        expect(compiled.Check(input)).toBe(false);
        expect(wireCompiled.Check(input)).toBe(false);
      }
    }
  });

  it("checks Json values dynamically with the same results and errors as the serialized cyclic schema", () => {
    // The serialized schema has no `~json` marker, so it takes TypeBox's standard `$ref` path.
    const wireSchema = z.record(z.string(), z.json()).parse(JSON.parse(JSON.stringify(JsonValueSchema)));
    const hidden = Object.defineProperty({ visible: 1 }, "hidden", { value: undefined, enumerable: false });
    const values: unknown[] = [
      null, true, 0, -1.5, "", [], {}, [1, [2, [3, { a: null }]]], { a: { b: ["c", false] } },
      // eslint-disable-next-line no-sparse-arrays -- holes are skipped by `items`
      [1, , 3], new Date(0), new Map([[1, 2]]), { [Symbol("s")]: undefined }, hidden,
      undefined, NaN, -Infinity, 1n, () => 1, Symbol("s"), [1, undefined], { a: [{ b: NaN }] },
    ];
    for (const value of values) {
      for (const depth of [0, 3]) {
        const nested = nest(value, depth);
        expect(Value.Check(JsonValueSchema, nested)).toBe(Value.Check(wireSchema, nested));
        expect([...Value.Errors(JsonValueSchema, nested)]).toEqual([...Value.Errors(wireSchema, nested)]);
      }
    }
    // Keys evaluated by the Json object and array branches still satisfy unevaluated keywords.
    for (const json of [JsonValueSchema, wireSchema]) {
      const closed = Type.Object({}, { allOf: [json], unevaluatedProperties: false });
      expect(Value.Check(closed, { a: [1] })).toBe(true);
      const closedItems = Type.Array(Type.Unknown(), { allOf: [json], unevaluatedItems: false });
      expect(Value.Check(closedItems, [1, { a: 2 }])).toBe(true);
    }
  });

  it("validates a full tool-heavy chat snapshot and trajectory quickly without schema compilation", () => {
    // Browsers without `unsafe-eval` use TypeBox's dynamic checker. Before the Json fast path,
    // a 160-item snapshot like this took about 800 ms per check on a laptop; it now takes ~15 ms.
    const parameters = { pattern: "needle", path: "src/", options: { context: 2, globs: ["*.ts", "*.tsx"] } };
    const transcript = Array.from({ length: 160 }, (_, index) => index % 2 === 0
      ? {
        id: `assistant-${String(index)}`, timestamp: index, role: "assistant", status: "complete", stopReason: "toolUse",
        model: { provider: "provider", id: "model" },
        usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        content: [
          { type: "thinking", thinking: "Considering the next search." },
          { type: "toolCall", toolCallId: `call-${String(index)}`, toolName: "call_tools", input: { tool: { name: "grep" }, parameters } },
        ],
      }
      : {
        ...toolBase, id: `tool-${String(index)}`, timestamp: index, toolCallId: `call-${String(index - 1)}`, toolName: "call_tools",
        input: { tool: { name: "grep" }, parameters }, content: [{ type: "text", text: "src/a.ts:1: needle" }],
        details: { gateway: { tool: "grep", matches: [{ path: "src/a.ts", line: 1, ranges: [[0, 6]] }] } },
      });
    const snapshot = {
      id: "chat", cwd: "/", createdAt: 1, updatedAt: 1, phase: "idle", model: { provider: "provider", id: "model" },
      thinkingLevel: "off", revision: 1, transcript, pendingWork: [],
    };
    const trajectory = { sessionId: "chat", title: "Chat", revision: "r1", updatedAt: 1, items: transcript };
    expect(Value.Check(SessionSnapshotSchema, snapshot)).toBe(true);
    const startedAt = performance.now();
    expect(chatSnapshotSchema.parse(snapshot)).toBe(snapshot);
    expect(sessionTrajectorySchema.parse(trajectory).items).toHaveLength(160);
    for (const item of transcript) sessionHistoryItemSchema.parse(item);
    // A generous budget that still fails by an order of magnitude if the `$ref` walk returns.
    expect(performance.now() - startedAt).toBeLessThan(400);
  });

  it("rejects non-JSON leaves in the actual transcript input and details at every tested depth", () => {
    const compiled = Compile(SessionHistoryItemSchema);
    for (const depth of [3, 8, 16, 32]) {
      const valid = { ...toolBase, input: nest({ answer: 42 }, depth), details: nest([null, true], depth) };
      expect(Value.Check(SessionHistoryItemSchema, valid)).toBe(true);
      expect(compiled.Check(valid)).toBe(true);
      expect(sessionHistoryItemSchema.parse(valid)).toBe(valid);
      for (const field of ["input", "details"]) {
        for (const leaf of [undefined, () => 1, 1n]) {
          const invalid = { ...valid, [field]: nest(leaf, depth) };
          expect(Value.Check(SessionHistoryItemSchema, invalid)).toBe(false);
          expect(compiled.Check(invalid)).toBe(false);
          expect(sessionHistoryItemSchema.safeParse(invalid).success).toBe(false);
        }
      }
    }
  });
});
