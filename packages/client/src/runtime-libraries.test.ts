import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { fetchRuntimeLibrary } from "./index.js";

const connection = { serverId: crypto.randomUUID(), token: crypto.randomUUID(), httpOrigin: "https://example.test", webSocketUrl: "wss://example.test/pi" };
const digest = createHash("sha256").update("build").digest("hex");
afterEach(() => vi.unstubAllGlobals());

it("shares authenticated immutable reads by build digest without URL credentials", async () => {
  vi.stubGlobal("location", { origin: connection.httpOrigin });
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => new Response("build"));
  vi.stubGlobal("fetch", fetch);
  expect(await Promise.all([fetchRuntimeLibrary(connection, digest), fetchRuntimeLibrary(connection, digest)])).toEqual(["build", "build"]);
  expect(fetch).toHaveBeenCalledTimes(1);
  const [url, options] = fetch.mock.calls[0]!;
  expect(String(url)).toBe(`${connection.httpOrigin}/app/runtime-libraries/${digest}`);
  expect(new Headers(options?.headers).has("Authorization")).toBe(true);
  expect(options?.integrity).toBe(`sha256-${Buffer.from(digest, "hex").toString("base64")}`);
  expect(options?.cache).toBe("default");
  expect(() => fetchRuntimeLibrary(connection, "../unknown")).toThrow();
});

it("never caches a credential-bearing cross-origin URL or retains a failed read", async () => {
  vi.stubGlobal("location", { origin: "null" });
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response("missing", { status: 404 }))
    .mockResolvedValueOnce(new Response("build"));
  vi.stubGlobal("fetch", fetch);
  await expect(fetchRuntimeLibrary(connection, digest)).rejects.toThrow("Could not load");
  await expect(fetchRuntimeLibrary(connection, digest)).resolves.toBe("build");
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls.every(([, init]) => init?.cache === "no-store")).toBe(true);
});
