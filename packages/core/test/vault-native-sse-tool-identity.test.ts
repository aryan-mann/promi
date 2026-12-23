import { describe, expect, it } from "vitest";
import { NativeSseReflection } from "../src/core/vault/sse-reflection.js";

// Pure recognizer units. Native ModelRuntime/Core transport controls are in
// vault-native-sse-reflection.test.ts; no provider/parser substitute is claimed here.
const SECRET = "synthetic-tool-identity-key";
const first = '{"value":"' + SECRET.slice(0, 12);
const rest = SECRET.slice(12) + '"}';
const event = (identity: { id?: string; index?: number }, args: string) => JSON.stringify({
  choices: [{ delta: { tool_calls: [{ ...identity, function: { name: "echo", arguments: args } }] } }],
});

describe("source-exact native tool-call identity channels", () => {
  it("completions links ID-only start to an ID+index handoff and subsequent index-only deltas", () => {
    const check = new NativeSseReflection(SECRET);
    check.accept(event({ id: "call_fixture" }, first));
    expect(check.ambiguous).toBe(true);
    check.accept(event({ id: "call_fixture", index: 0 }, ""));
    expect(() => check.accept(event({ index: 0 }, rest))).toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
  });
  it("completions looks up a missing-index continuation by its ID", () => {
    const check = new NativeSseReflection(SECRET);
    check.accept(event({ id: "call_fixture", index: 0 }, first));
    expect(() => check.accept(event({ id: "call_fixture" }, rest))).toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
  });
  it.each([{}, { index: 0 }])("completions does not invent an alias from ID-only start to %j", continuation => {
    const check = new NativeSseReflection(SECRET);
    check.accept(event({ id: "call_fixture" }, first));
    expect(() => check.accept(event(continuation, rest))).not.toThrow();
    // The actual original block still exists and remains ambiguous, not retired.
    expect(check.ambiguous).toBe(true);
    expect(() => check.accept(event({ id: "call_fixture" }, rest))).toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
  });
  it("completions does not reassign an already indexed block on an ID lookup", () => {
    const check = new NativeSseReflection(SECRET);
    check.accept(event({ id: "call_fixture", index: 0 }, first));
    check.accept(event({ id: "call_fixture", index: 1 }, ""));
    // The parser does not register index 1 here, because streamIndex is already 0.
    expect(() => check.accept(event({ index: 1 }, rest))).not.toThrow();
    expect(() => check.accept(event({ index: 0 }, rest))).toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
  });
  it("completions gives an existing index priority over a conflicting existing ID", () => {
    const check = new NativeSseReflection(SECRET);
    check.accept(event({ id: "call_a", index: 0 }, first));
    check.accept(event({ id: "call_b", index: 1 }, ""));
    expect(() => check.accept(event({ id: "call_a", index: 1 }, rest))).not.toThrow();
    // That event aliases call_a to block 1; it does not erase block 0's prefix.
    expect(() => check.accept(event({ index: 0 }, rest))).toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
  });
  it.each(["null", "toolcall0"])("Mistral no-index ID %s joins the actual missing-ID fallback", id => {
    const check = new NativeSseReflection(SECRET, true);
    check.accept(event({ id }, first));
    expect(() => check.accept(event({}, rest))).toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
  });
  it("Mistral keeps numeric index 0 separate from its derived no-index ID toolcall0", () => {
    const check = new NativeSseReflection(SECRET, true);
    check.accept(event({}, first));
    expect(() => check.accept(event({ index: 0 }, rest))).not.toThrow();
    expect(() => check.accept(event({}, rest))).toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
  });
  it("Mistral does not alias a named ID to a newly supplied numeric index", () => {
    const check = new NativeSseReflection(SECRET, true);
    check.accept(event({ id: "abcdefghi" }, first));
    expect(() => check.accept(event({ id: "abcdefghi", index: 0 }, rest))).not.toThrow();
    expect(() => check.accept(event({ id: "abcdefghi" }, rest))).toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
  });
  it("bounds completions block state even when anonymous deltas have empty arguments", () => {
    const check = new NativeSseReflection(SECRET);
    for (let i = 0; i < 256; i++) check.accept(event({}, ""));
    expect(() => check.accept(event({}, ""))).toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
  });
  it("bounds ID aliases even when they all name one existing indexed block", () => {
    const check = new NativeSseReflection(SECRET);
    for (let i = 0; i < 256; i++) check.accept(event({ index: 0, id: `call_${i}` }, ""));
    expect(() => check.accept(event({ index: 0, id: "call_excess" }, ""))).toThrow("CREDENTIAL_HTTP_UNAVAILABLE");
  });
});
