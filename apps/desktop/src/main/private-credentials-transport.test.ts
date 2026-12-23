import { createServer, get } from "node:http";
import { once } from "node:events";
import { afterEach, describe, expect, it } from "vitest";
import { guardPrivateCredentials } from "../../scripts/private-credentials-wire.mjs";

const close: Array<() => Promise<void>> = [];
afterEach(async () => { for (const dispose of close.splice(0)) await dispose(); });

/** Real IncomingMessage/socket/headers; isolates the front-door transport guard, not Core auth. */
async function listener(expected: (origin: string) => string = (origin) => origin) {
  let origin = "";
  const server = createServer((request, response) => {
    if (guardPrivateCredentials(request, response, expected(origin))) return;
    response.writeHead(200); response.end("allowed");
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  close.push(async () => { server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing listener address");
  origin = `http://127.0.0.1:${address.port}`;
  return origin;
}

describe("private credential front-door transport", () => {
  it("allows local same-origin JSON and keeps unrelated routes unchanged", async () => {
    const origin = await listener();
    const response = await fetch(`${origin}/app/vault/keys`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: "{}" });
    expect(response.status).toBe(200);
    expect((await fetch(`${origin}/health`)).status).toBe(200);
    expect((await fetch(`${origin}/app/vault`)).status).toBe(200);
  });
  const invalidHeaders: Record<string, string>[] = [
    { Origin: "http://foreign.example", "Content-Type": "application/json" },
    { "Content-Type": "application/json" },
    { Origin: "null", "Content-Type": "application/json" },
    { "Sec-Fetch-Site": "cross-site", "Content-Type": "application/json" },
  ];
  it.each(invalidHeaders)("rejects foreign, absent and opaque mutation origins", async (headers) => {
    const origin = await listener();
    const response = await fetch(`${origin}/app/vault/setup`, { method: "POST", headers, body: "{}" });
    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ error: "secure_same_origin_entry_required" });
  });
  it("rejects non-JSON, mismatched Host and cleartext masquerading as HTTPS", async () => {
    const origin = await listener();
    expect((await fetch(`${origin}/app/vault/setup`, { method: "POST", headers: { Origin: origin, "Content-Type": "text/plain" }, body: "{}" })).status).toBe(403);
    const mismatchedHost = await new Promise<number>((resolve, reject) => {
      get(`${origin}/app/vault`, { headers: { Host: "foreign.example" } }, (response) => {
        response.resume(); response.on("end", () => resolve(response.statusCode ?? 0));
      }).on("error", reject);
    });
    expect(mismatchedHost).toBe(403);
    const tls = await listener((value) => value.replace("http:", "https:"));
    expect((await fetch(`${tls}/app/vault`, { headers: { "X-Forwarded-Proto": "https" } })).status).toBe(403);
  });
  it("never admits a remote cleartext origin just because its proxy peer is local", async () => {
    const origin = await listener(() => "http://remote.example");
    expect((await fetch(`${origin}/app/vault`, { headers: { Host: "remote.example" } })).status).toBe(403);
  });
});
