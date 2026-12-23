import { once } from "node:events";
import { createServer, request as httpRequest } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { tailscaleSharingStatusSchema, tailscaleSharingUpdateSchema } from "@promi/protocol";
import { createSharingRequest, unsupportedSharing } from "../../scripts/tailscale-sharing.mjs";
// @ts-expect-error Plain-Node schema mirror; parity below covers the boundary.
import * as wire from "../../scripts/tailscale-sharing-wire.mjs";
import type { TailscaleServeController } from "../../scripts/tailscale-serve.mjs";
import { guardPrivateCredentials } from "../../scripts/private-credentials-wire.mjs";

const close: Array<() => Promise<void>> = [];
afterEach(async () => { for (const dispose of close.splice(0)) await dispose(); });

async function fixture() {
  let origin = "";
  let generation = "current";
  let updates = 0;
  const controller: TailscaleServeController = {
    status: async () => ({ ...unsupportedSharing("Local only"), supported: true, revision: "r1" }),
    update: async (input) => { updates++; return { ...unsupportedSharing(""), ...input, supported: true, message: null }; },
    authorize: () => false,
    close: async () => {},
  };
  const handler = createSharingRequest({ controller, origin: () => origin, authorized: (request) => request.headers.cookie === "fixture-login", generation: () => generation, reason: "" });
  const server = createServer((request, response) => {
    void handler(request, response).then((handled) => { if (!handled) { response.writeHead(404); response.end(); } });
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No fixture address");
  origin = `http://127.0.0.1:${address.port}`;
  close.push(async () => { server.closeAllConnections(); await new Promise<void>((done) => server.close(() => done())); });
  return { origin, get updates() { return updates; }, setGeneration(value: string) { generation = value; } };
}

// Isolated host HTTP units: no agent/core substitute is represented as a product integration test.
describe("host-owned sharing HTTP contract", () => {
  it("requires login, exact same origin JSON and current generation before changing settings", async () => {
    const f = await fixture();
    const endpoint = `${f.origin}/__promi/sharing`;
    expect((await fetch(endpoint)).status).toBe(401);
    const headers = { Cookie: "fixture-login", Origin: f.origin, "Content-Type": "application/json", "X-Promi-Generation": "current" };
    const body = JSON.stringify({ revision: "r1", enabled: false, allowedLogin: "owner@example.com" });
    expect((await fetch(endpoint, { headers })).status).toBe(200);
    const invalidHeaders: Record<string, string>[] = [{ Origin: "https://foreign.example" }, { "X-Promi-Generation": "old" }, { "Content-Type": "text/plain" }, { "Sec-Fetch-Site": "cross-site" }];
    for (const patch of invalidHeaders) {
      expect((await fetch(endpoint, { method: "PUT", headers: { ...headers, ...patch }, body })).status).toBeGreaterThanOrEqual(400);
    }
    expect(f.updates).toBe(0);
    const saved = await fetch(endpoint, { method: "PUT", headers, body });
    expect(saved.status).toBe(200);
    expect(tailscaleSharingStatusSchema.parse(await saved.json()).enabled).toBe(false);
    expect(f.updates).toBe(1);
    expect((await fetch(endpoint, { method: "PUT", headers, body: body.replace('"r1"', '"r1","command":"funnel"') })).status).toBe(409);
    expect((await fetch(endpoint, { method: "PUT", headers, body: " ".repeat(2049) })).status).toBe(413);
    expect(f.updates).toBe(1);
  });

  it("rechecks the generation after an incomplete mutation body arrives", async () => {
    const f = await fixture();
    const body = JSON.stringify({ revision: "r1", enabled: true, allowedLogin: "owner@example.com" });
    const status = await new Promise<number>((done, fail) => {
      const request = httpRequest(`${f.origin}/__promi/sharing`, { method: "PUT", headers: {
        Cookie: "fixture-login", Origin: f.origin, "Content-Type": "application/json", "X-Promi-Generation": "current", "Content-Length": Buffer.byteLength(body),
      } }, (response) => { response.resume(); response.on("end", () => done(response.statusCode ?? 0)); });
      request.on("error", fail);
      request.write(body.slice(0, 5));
      f.setGeneration("next");
      request.end(body.slice(5));
    });
    expect(status).toBe(409); expect(f.updates).toBe(0);
  });

  it("keeps host and protocol schema behavior aligned", () => {
    const valid = { revision: "r1", enabled: true, allowedLogin: "owner@example.com" };
    for (const value of [valid, { ...valid, command: "funnel" }, { ...valid, enabled: "true" }, { ...valid, revision: "" }, { ...valid, allowedLogin: "a".repeat(255) }]) {
      expect(wire.tailscaleSharingUpdateSchema.safeParse(value).success).toBe(tailscaleSharingUpdateSchema.safeParse(value).success);
    }
    for (const value of [unsupportedSharing("Unavailable"), { ...unsupportedSharing(""), state: "public" }, { ...unsupportedSharing(""), privateToken: "forbidden" }]) {
      expect(wire.tailscaleSharingStatusSchema.safeParse(value).success).toBe(tailscaleSharingStatusSchema.safeParse(value).success);
    }
  });
});

it("does not infer private HTTPS entry from client headers, but accepts explicit host proxy context", async () => {
  const origin = "https://promi.example.ts.net";
  const server = createServer((request, response) => {
    // Only this test listener explicitly supplies proxy context. Production does so only on its owner-gated Serve ingress.
    const trusted = request.url?.includes("trusted=1") ? origin : undefined;
    if (guardPrivateCredentials(request, response, origin, trusted)) return;
    response.end("allowed");
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  close.push(async () => { server.closeAllConnections(); await new Promise<void>((done) => server.close(() => done())); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No fixture address");
  const call = (path: string, requestOrigin = origin) => new Promise<number>((done, fail) => {
    const req = httpRequest({ host: "127.0.0.1", port: address.port, path, method: "POST", headers: {
      Host: new URL(origin).host, Origin: requestOrigin, "Content-Type": "application/json", "X-Forwarded-Proto": "https", "Tailscale-User-Login": "owner@example.com",
    } }, (response) => { response.resume(); response.on("end", () => done(response.statusCode ?? 0)); });
    req.on("error", fail); req.end("{}");
  });
  expect(await call("/app/vault/setup")).toBe(403);
  expect(await call("/app/vault/setup?trusted=1")).toBe(200);
  expect(await call("/app/vault/setup?trusted=1", "https://foreign.example")).toBe(403);
});
