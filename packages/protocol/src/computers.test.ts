import { describe, expect, it } from "vitest";
import { computerCommandSchema, computerProviderDeclarationSchema, computerHostRequestSchema } from "./computers.js";

describe("portable computer contracts", () => {
  const declaration = { kind: "computerProvider", id: "screen", label: "Screen", description: "An optional driver", protocolVersion: 1, tool: "screen_handler", capabilities: ["stream"] };
  it("allows independent stream, observation and input adapters without an OS-specific schema", () => {
    for (const capabilities of [["stream"], ["observe", "input"], ["input"]]) {
      expect(computerProviderDeclarationSchema.parse({ ...declaration, capabilities }).capabilities).toEqual(capabilities);
    }
  });
  it("rejects raw endpoints, unsupported capabilities, duplicate grants and contract versions", () => {
    for (const extra of [{ url: "http://localhost:1234" }, { capabilities: ["audio"] }, { capabilities: ["input", "input"] }, { protocolVersion: 2 }]) {
      expect(computerProviderDeclarationSchema.safeParse({ ...declaration, ...extra }).success).toBe(false);
    }
  });
  it("bounds input/signaling and never accepts a caller-provided actor", () => {
    expect(computerCommandSchema.safeParse({ operation: "signal", signal: { type: "offer", sdp: "x".repeat(128_001) } }).success).toBe(false);
    expect(computerCommandSchema.safeParse({ operation: "input", sequence: 1, generation: "g", input: { kind: "pointer", action: "down", x: Number.NaN, y: 1 } }).success).toBe(false);
    expect(computerHostRequestSchema.safeParse({ operation: "present", provider: "screen", actor: "human" }).success).toBe(false);
    expect(computerHostRequestSchema.safeParse({ operation: "present", provider: "screen" }).success).toBe(true);
  });
});
