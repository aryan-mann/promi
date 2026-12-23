import { describe, expect, it } from "vitest";
import { generationHeaders, generationsMatch, generationUrl } from "./generation.js";
import { coreConnectionSchema } from "@promi/protocol";

const generation = "57b17721-6387-443d-ae79-de0675e67885";
describe("page generation binding", () => {
  it("permits same-generation reconnect and unsupervised hosts, but never a promotion or mode change", () => {
    expect(generationsMatch(generation, generation)).toBe(true);
    expect(generationsMatch(undefined, undefined)).toBe(true);
    expect(generationsMatch(generation, "7b89ac0f-e538-4027-933d-521c997f093c")).toBe(false);
    expect(generationsMatch(undefined, generation)).toBe(false);
    expect(generationsMatch(generation, undefined)).toBe(false);
  });
  it("binds the host's WebSocket query without changing auth or contract", () => {
    const url = new URL(generationUrl("wss://example.test/pi?token=secret&contract=1", generation));
    expect(url.searchParams.get("promiGeneration")).toBe(generation);
    expect(url.searchParams.get("token")).toBe("secret");
    expect(url.searchParams.get("contract")).toBe("1");
    expect(new URL(generationUrl("ws://localhost/pi", undefined)).search).toBe("");
  });
  it("keeps HTTP headers while binding the page rather than the discovered generation", () => {
    const headers = generationHeaders(generation, { "Content-Type": "application/json" });
    expect(headers.get("X-Promi-Generation")).toBe(generation);
    expect(headers.get("Content-Type")).toBe("application/json");
    expect(generationHeaders(undefined).has("X-Promi-Generation")).toBe(false);
  });
  it("validates optional generation identity at discovery", () => {
    const connection = { serverId: generation, httpOrigin: "https://example.test", webSocketUrl: "wss://example.test/pi", token: "x".repeat(32) };
    expect(coreConnectionSchema.parse(connection).generation).toBeUndefined();
    expect(coreConnectionSchema.parse({ ...connection, generation }).generation).toBe(generation);
    expect(coreConnectionSchema.safeParse({ ...connection, generation: "not-a-uuid" }).success).toBe(false);
  });
});
