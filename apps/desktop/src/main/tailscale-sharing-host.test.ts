import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { request } from "node:http";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createBrowserSharing } from "../../scripts/tailscale-sharing-host.mjs";
import { createLifecycleSupervisor } from "../../scripts/lifecycle-supervisor.mjs";
// Actual shared launcher authentication API has adjacent declarations.
import { PasswordGate, preparePasswordVerifier } from "../../scripts/password-auth.mjs";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

// Real host/controller/password/supervisor sockets and private files; fake daemon only.
// No agent runtime is started and this does not certify a live Tailscale deployment.
it("shares one supervisor through an owner-and-login gated Serve ingress without reconfiguring the core", async () => {
  const root = await mkdtemp(join(tmpdir(), "promi-serve-host-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const supervisor = await createLifecycleSupervisor({ root: join(root, "lifecycle"), profileRoot: root, repositoryRoot: root });
  cleanup.push(() => supervisor.close());
  const before = supervisor.inspect();
  const password = "scratch-only-password";
  const passwordGate = new PasswordGate(preparePasswordVerifier({ PROMI_PROFILE_HOME: root, PROMI_PASSWORD: password }));
  const origin = "https://promi.example.ts.net";
  const identity = "owner@example.com";
  let target: string | undefined;
  const run = async (args: string[]) => {
    if (args[0] === "status") return JSON.stringify({ BackendState: "Running", Self: { DNSName: "promi.example.ts.net.", UserID: 1 }, User: { "1": { LoginName: identity } }, CertDomains: ["promi.example.ts.net"] });
    if (args[1] === "status") return JSON.stringify(target ? { TCP: { "443": { HTTPS: true } }, Web: { "promi.example.ts.net:443": { Handlers: { "/": { Proxy: target } } } } } : {});
    if (args.at(-1) === "off") target = undefined;
    else target = args.at(-1);
    return "";
  };
  const controller = await createBrowserSharing({ profileRoot: root, supervisor, rendererOutput: root, passwordGate, run });
  cleanup.push(() => controller.close());
  await controller.update({ revision: (await controller.status()).revision, enabled: true, allowedLogin: "" });
  expect((await controller.status()).state).toBe("on");
  if (!target) throw new Error("Fixture route not configured");
  const endpoint = new URL(target);
  const call = (path: string, headers: Record<string, string> = {}, body?: string) => new Promise<{ status: number; cookie: string | undefined; body: string }>((done, fail) => {
    const req = request({ hostname: endpoint.hostname, port: endpoint.port, path, method: body === undefined ? "GET" : "POST", headers: { Host: new URL(origin).host, ...headers } }, (response) => {
      let content = ""; response.setEncoding("utf8"); response.on("data", (part) => { content += part; });
      response.on("end", () => done({ status: response.statusCode ?? 0, cookie: response.headers["set-cookie"]?.[0], body: content }));
    });
    req.on("error", fail); req.end(body);
  });
  expect((await call("/__supervisor")).status).toBe(401);
  expect((await call("/__promi/login", { "Tailscale-User-Login": "other@example.com", Origin: origin, "Content-Type": "application/json" }, JSON.stringify({ password }))).status).toBe(401);
  const login = await call("/__promi/login", { "Tailscale-User-Login": identity, Origin: origin, "Content-Type": "application/json" }, JSON.stringify({ password }));
  expect(login.status).toBe(204); expect(login.cookie).toContain("Secure"); expect(login.cookie).toContain("HttpOnly");
  const cookie = login.cookie?.split(";")[0];
  if (!cookie) throw new Error("Fixture login missing");
  const auth = { "Tailscale-User-Login": identity, Cookie: cookie };
  expect((await call("/__supervisor/api/status", auth)).status).toBe(200);
  expect((await call("/__supervisor/api/status", { ...auth, "Tailscale-User-Login": "other@example.com" })).status).toBe(401);
  expect((await call("/__supervisor/api/status", { ...auth, Host: "foreign.example" })).status).toBe(403);
  expect((await call("/app/vault/setup", { ...auth, Origin: "https://foreign.example", "Content-Type": "application/json" }, "{}")).status).toBe(403);
  const remoteSettings = await call("/__promi/sharing", auth);
  expect(remoteSettings.status).toBe(200); expect(JSON.parse(remoteSettings.body).supported).toBe(false);
  const idle = createConnection({ host: endpoint.hostname, port: Number(endpoint.port) });
  await once(idle, "connect");
  const disconnected = once(idle, "close");
  await controller.update({ revision: (await controller.status()).revision, enabled: false, allowedLogin: identity });
  await disconnected;
  expect((await controller.status()).state).toBe("off");
  expect(target).toBeUndefined();
  expect(supervisor.inspect()).toEqual(before);
}, 15_000);
