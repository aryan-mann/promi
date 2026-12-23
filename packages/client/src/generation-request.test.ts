import { afterEach, expect, it, vi } from "vitest";

const page = "57b17721-6387-443d-ae79-de0675e67885";
const next = "7b89ac0f-e538-4027-933d-521c997f093c";
const connection = { serverId: page, httpOrigin: "https://example.test", webSocketUrl: "wss://example.test/pi", token: "x".repeat(32), generation: page };
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

it("does not retry a mutation rejected after promotion and latches refresh-required", async () => {
  vi.stubGlobal("document", { querySelector: () => ({ getAttribute: () => page }) });
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ error: "Stale page" }, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ ...connection, generation: next }));
  vi.stubGlobal("fetch", fetch);
  const client = await import("./index.js");
  await expect(client.markSessionUnread(connection, "chat")).rejects.toBeInstanceOf(client.RefreshRequiredError);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("X-Promi-Generation")).toBe(page);
  expect(fetch.mock.calls[1]?.[0]).toBe("/__promi/connection");
  expect(client.isRefreshRequired()).toBe(true);
  await expect(client.markSessionUnread(connection, "chat")).rejects.toBeInstanceOf(client.RefreshRequiredError);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("rejects generation discovery before a replacement client can attach", async () => {
  vi.stubGlobal("document", { querySelector: () => ({ getAttribute: () => page }) });
  const client = await import("./index.js");
  expect(() => client.assertPageGeneration(connection)).not.toThrow();
  expect(() => client.assertPageGeneration({ ...connection, generation: next })).toThrow(client.RefreshRequiredError);
});
