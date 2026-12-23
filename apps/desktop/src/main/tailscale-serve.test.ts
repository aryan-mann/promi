import { chmod, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createTailscaleServe } from "../../scripts/tailscale-serve.mjs";
import type { ServeRequest, TailscaleServeController } from "../../scripts/tailscale-serve.mjs";

const disposals: Array<() => Promise<void>> = [];
afterEach(async () => { for (const dispose of disposals.splice(0).reverse()) await dispose(); });
const origin = "https://node.example.ts.net";
const host = "node.example.ts.net:443";
const owner = "owner@example.com";
const request = (value: string | string[] | undefined = owner): ServeRequest => ({ headers: { "tailscale-user-login": value } });

type Serve = {
  TCP?: Record<string, { HTTPS: boolean }>;
  Web?: Record<string, { Handlers: Record<string, { Proxy: string }> }>;
  AllowFunnel?: Record<string, boolean>;
};
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "promi-serve-test-"));
  disposals.push(() => rm(directory, { recursive: true, force: true }));
  let serve: Serve = {};
  const daemon = {
    BackendState: "Running", Self: { DNSName: "node.example.ts.net.", UserID: 7, Tags: [] as string[] },
    User: { "7": { LoginName: "Owner@Example.com" } }, CertDomains: ["node.example.ts.net"],
  };
  const calls: string[][] = [];
  const binds: Array<{ origin: string; port?: number }> = [];
  let socketClosures = 0;
  let hostClosures = 0;
  let ingressClosures = 0;
  let failOff = false;
  let failRun = false;
  let failReadback = false;
  let controller: TailscaleServeController;
  const run = async (args: string[]): Promise<string> => {
    calls.push([...args]);
    if (failRun) throw new Error("SECRET stderr, token, local path");
    if (args[0] === "status") return JSON.stringify(daemon);
    if (args[1] === "status") return JSON.stringify(serve);
    if (args.at(-1) === "off") {
      if (failOff) throw new Error("SECRET removal failed");
      const handlers = serve.Web?.[host]?.Handlers;
      if (handlers) delete handlers["/"];
      if (handlers && Object.keys(handlers).length === 0) {
        delete serve.Web?.[host]; delete serve.TCP?.["443"];
      }
    } else if (!failReadback) {
      serve.TCP ??= {}; serve.Web ??= {};
      serve.TCP["443"] = { HTTPS: true };
      serve.Web[host] ??= { Handlers: {} };
      serve.Web[host].Handlers["/"] = { Proxy: args.at(-1)! };
    }
    return "";
  };
  const options = {
    directory, run,
    startIngress: async (input: { origin: string; port?: number; authorize: (req: ServeRequest) => boolean }) => {
      binds.push({ origin: input.origin, ...(input.port ? { port: input.port } : {}) });
      expect(input.authorize(request())).toBe(false);
      return { port: input.port ?? 32123, close: async () => { ingressClosures++; }, closeConnections: () => { socketClosures++; } };
    },
    closeConnections: () => { hostClosures++; },
  };
  controller = await createTailscaleServe(options);
  disposals.push(() => controller.close());
  const enable = async (allowedLogin = "") => controller.update({ revision: (await controller.status()).revision, enabled: true, allowedLogin });
  return {
    directory, daemon, calls, binds, options, controller, enable,
    get serve() { return serve; }, set serve(value: Serve) { serve = value; },
    get socketClosures() { return socketClosures; }, get hostClosures() { return hostClosures; },
    get ingressClosures() { return ingressClosures; },
    set failOff(value: boolean) { failOff = value; }, set failRun(value: boolean) { failRun = value; },
    set failReadback(value: boolean) { failReadback = value; },
  };
}

it("starts default-off without any subprocess or ingress, and persists a private verified receipt before admission", async () => {
  const f = await fixture();
  expect(f.calls).toEqual([]); expect(f.binds).toEqual([]);
  expect(await f.controller.status()).toMatchObject({ supported: true, enabled: false, state: "off", origin: null, allowedLogin: "", message: null });
  expect(f.calls).toEqual([]);
  expect(f.controller.authorize(request())).toBe(false);
  const enabled = await f.enable();
  expect(enabled).toMatchObject({ enabled: true, allowedLogin: owner, origin, state: "on", message: null });
  expect(f.calls).toContainEqual(["serve", "--bg", "--https=443", "--set-path=/", "--yes=false", "http://127.0.0.1:32123"]);
  expect(f.calls.at(-1)).toEqual(["serve", "status", "--json"]);
  const path = join(f.directory, "tailscale-serve.json");
  expect((await stat(path)).mode & 0o777).toBe(0o600);
  expect(JSON.parse(await readFile(path, "utf8"))).toMatchObject({ enabled: true, receipt: { origin, port: 32123 } });
  expect(f.controller.authorize(request())).toBe(true);
  // Identity admission is NOT password/session admission. Parent transport tests own that independent gate.
});

it("requires one normalized owner Login header and denies missing, mismatched, tagged or malformed identity", async () => {
  const f = await fixture(); await f.enable();
  expect(f.controller.authorize({ headers: {} })).toBe(false);
  for (const value of ["", "other@example.com", "owner @example.com", "owner@example.com\n", "owner@example.com\t", "ownér@example.com", [owner], `${owner},${owner}`]) {
    expect(f.controller.authorize(request(value))).toBe(false);
  }
  expect(f.controller.authorize({ headers: { "Tailscale-User-Login": " Owner@Example.COM " } })).toBe(true);
  expect(f.controller.authorize({ headers: { "tailscale-user-login": owner, "Tailscale-User-Login": owner } })).toBe(false);
  expect(f.controller.authorize({ headers: { "tailscale-user-login": owner, "tailscale-user-tags": "tag:server" } })).toBe(false);
  expect(f.controller.authorize({ headers: { "tailscale-user-login": owner, "tailscale-funnel-request": "?1" } })).toBe(false);
});

it("serializes competing CAS updates and rejects the stale revision", async () => {
  const f = await fixture();
  const revision = (await f.controller.status()).revision;
  const results = await Promise.allSettled([
    f.controller.update({ revision, enabled: true, allowedLogin: "" }),
    f.controller.update({ revision, enabled: false, allowedLogin: "" }),
  ]);
  expect(results[0]?.status).toBe("fulfilled");
  expect(results[1]).toMatchObject({ status: "rejected", reason: { code: "revision_conflict" } });
});

it("does not auto-enable HTTPS, admit tagged owners or allow an email override", async () => {
  const f = await fixture();
  f.daemon.CertDomains = [];
  expect((await f.enable()).message).toContain("HTTPS certificates");
  f.daemon.CertDomains = ["node.example.ts.net"];
  f.daemon.Self.Tags = ["tag:server"];
  expect((await f.enable()).state).toBe("error");
  f.daemon.Self.Tags = [];
  expect((await f.enable("other@example.com")).state).toBe("error");
  delete (f.daemon.User as Partial<typeof f.daemon.User>)["7"];
  expect((await f.enable()).state).toBe("error");
  expect(f.calls.every((args) => args.at(-1) === "--json")).toBe(true);
  expect(f.binds).toEqual([]);
});

it("refuses foreign 443, unexpected shape and Funnel anywhere without mutation", async () => {
  const f = await fixture();
  const conflicts: Serve[] = [
    { TCP: { "443": { HTTPS: true } }, Web: { [host]: { Handlers: { "/": { Proxy: "http://127.0.0.1:9999" } } } } },
    { AllowFunnel: { "other.example.ts.net:8443": true } },
    { TCP: { "443": { HTTPS: true } } },
  ];
  for (const value of conflicts) {
    f.serve = value;
    expect((await f.enable()).state).toBe("error");
  }
  expect(f.calls.every((args) => args.at(-1) === "--json")).toBe(true);
});

it("preserves unrelated ports and routes and removes only the owned root", async () => {
  const f = await fixture();
  f.serve = { TCP: { "8443": { HTTPS: true } }, Web: { "other.example.ts.net:8443": { Handlers: { "/": { Proxy: "http://127.0.0.1:9000" } } } } };
  await f.enable();
  f.serve.Web![host]!.Handlers["/unrelated"] = { Proxy: "http://127.0.0.1:9001" };
  const current = await f.controller.status();
  const off = await f.controller.update({ revision: current.revision, enabled: false, allowedLogin: owner });
  expect(off.state).toBe("off");
  expect(f.serve.Web![host]!.Handlers).toEqual({ "/unrelated": { Proxy: "http://127.0.0.1:9001" } });
  expect(f.serve.TCP!["8443"]).toEqual({ HTTPS: true });
  expect(f.calls).toContainEqual(["serve", "--https=443", "--set-path=/", "off"]);
  expect(f.calls.flat()).not.toContain("reset");
});

it("requires readback and explicit retry; status cannot re-admit after route loss", async () => {
  const f = await fixture();
  f.failReadback = true;
  expect((await f.enable()).state).toBe("error");
  expect(f.controller.authorize(request())).toBe(false);
  f.failReadback = false;
  expect((await f.enable()).state).toBe("on");
  const saved = structuredClone(f.serve);
  f.serve = {};
  expect((await f.controller.status()).state).toBe("error");
  f.serve = saved;
  expect((await f.controller.status()).state).toBe("error");
  expect(f.controller.authorize(request())).toBe(false);
  expect((await f.enable()).state).toBe("on");
});

it("revokes sockets immediately and durably saves off even when removal fails; retry cleans up", async () => {
  const f = await fixture(); const enabled = await f.enable();
  const before = f.socketClosures;
  f.failOff = true;
  const pending = f.controller.update({ revision: enabled.revision, enabled: false, allowedLogin: owner });
  expect(f.controller.authorize(request())).toBe(false);
  expect(f.socketClosures).toBeGreaterThan(before); expect(f.hostClosures).toBeGreaterThan(0);
  const off = await pending;
  expect(f.ingressClosures).toBe(0); // Deny-all port stays reserved while stale forwarding may exist.
  expect(off).toMatchObject({ enabled: false, state: "error" });
  expect(off.message).not.toContain("SECRET");
  expect(JSON.parse(await readFile(join(f.directory, "tailscale-serve.json"), "utf8"))).toMatchObject({ enabled: false, receipt: { port: 32123 } });
  f.failOff = false;
  expect((await f.controller.update({ revision: off.revision, enabled: false, allowedLogin: owner })).state).toBe("off");
  expect(f.ingressClosures).toBe(1);
});

it("re-reserves a deny-all port after a failed disable without mutating the daemon on restart", async () => {
  const f = await fixture(); const enabled = await f.enable();
  f.failOff = true;
  await f.controller.update({ revision: enabled.revision, enabled: false, allowedLogin: owner });
  await f.controller.close();
  const count = f.calls.length;
  const restarted = await createTailscaleServe(f.options); disposals.push(() => restarted.close());
  expect(f.calls.length).toBe(count);
  expect(f.binds.at(-1)).toEqual({ origin, port: 32123 });
  expect(restarted.authorize(request())).toBe(false);
  expect(await restarted.status()).toMatchObject({ enabled: false, state: "error" });
});

it("never removes a foreign replacement during off retry", async () => {
  const f = await fixture(); const enabled = await f.enable();
  f.serve.Web![host]!.Handlers["/"] = { Proxy: "http://127.0.0.1:4444" };
  const count = f.calls.length;
  expect((await f.controller.update({ revision: enabled.revision, enabled: false, allowedLogin: owner })).state).toBe("error");
  expect(f.calls.slice(count)).toEqual([["serve", "status", "--json"]]);
  expect(f.serve.Web![host]!.Handlers["/"]!.Proxy).toContain(":4444");
});

it("binds the persisted port on restart and verifies without mutating Serve", async () => {
  const f = await fixture(); await f.enable(); await f.controller.close();
  const count = f.calls.length;
  const restarted = await createTailscaleServe(f.options); disposals.push(() => restarted.close());
  expect(f.binds.at(-1)).toEqual({ origin, port: 32123 });
  expect(f.calls.slice(count)).toEqual([["status", "--peers=false", "--json"], ["serve", "status", "--json"]]);
  expect(restarted.authorize(request())).toBe(true);
  await restarted.close(); f.serve = {};
  const missing = await createTailscaleServe(f.options); disposals.push(() => missing.close());
  expect((await missing.status()).state).toBe("error");
  expect(missing.authorize(request())).toBe(false);
});

it("sanitizes CLI failures and revokes on owner change", async () => {
  const f = await fixture(); await f.enable();
  f.daemon.User["7"].LoginName = "new@example.com";
  expect((await f.controller.status()).state).toBe("error");
  expect(f.controller.authorize(request())).toBe(false);
  f.failRun = true;
  expect((await f.enable()).message).toBe("Tailscale is unavailable. Install Tailscale, start it and sign in, then retry.");
});

it("reads only this device's status and falls back to full status when the owner is absent", async () => {
  const f = await fixture(); await f.enable();
  const count = f.calls.length;
  await f.controller.status();
  expect(f.calls.slice(count, count + 1)).toEqual([["status", "--peers=false", "--json"]]);
  expect(f.calls.slice(count)).not.toContainEqual(["status", "--json"]);
  delete (f.daemon.User as Partial<typeof f.daemon.User>)["7"];
  const after = f.calls.length;
  expect((await f.controller.status()).state).toBe("error");
  expect(f.calls.slice(after, after + 2)).toEqual([["status", "--peers=false", "--json"], ["status", "--json"]]);
});

it("keeps verified sharing through a transient CLI failure during a status check", async () => {
  const f = await fixture(); await f.enable();
  const sockets = f.socketClosures, hosts = f.hostClosures;
  f.failRun = true;
  const degraded = await f.controller.status();
  expect(degraded).toMatchObject({ enabled: true, state: "on", message: expect.stringContaining("did not respond") });
  expect(degraded.message).not.toContain("SECRET");
  expect(f.controller.authorize(request())).toBe(true);
  expect(f.socketClosures).toBe(sockets); expect(f.hostClosures).toBe(hosts);
  f.failRun = false;
  expect(await f.controller.status()).toMatchObject({ state: "on", message: null });
  // A verified route mismatch still revokes, and a later CLI failure cannot re-admit it.
  f.serve = {};
  expect((await f.controller.status()).state).toBe("error");
  expect(f.socketClosures).toBeGreaterThan(sockets);
  f.failRun = true;
  expect((await f.controller.status()).state).toBe("error");
  expect(f.controller.authorize(request())).toBe(false);
});

it("denies immediately on email change even if the new owner policy is refused", async () => {
  const f = await fixture(); const enabled = await f.enable();
  const before = f.socketClosures;
  const pending = f.controller.update({ revision: enabled.revision, enabled: true, allowedLogin: "other@example.com" });
  expect(f.controller.authorize(request())).toBe(false);
  expect(f.socketClosures).toBeGreaterThan(before);
  expect((await pending).state).toBe("error");
});

it("refuses malformed, oversized, nonprivate and symlink configuration without executing commands or overwriting", async () => {
  const f = await fixture(); await f.controller.close();
  const path = join(f.directory, "tailscale-serve.json");
  for (const content of ["{bad json", "x".repeat(8193), JSON.stringify({ enabled: true })]) {
    await writeFile(path, content, { mode: 0o600 });
    const c = await createTailscaleServe(f.options);
    expect((await c.status()).message).toContain("unsafe or unreadable");
    expect((await c.update({ revision: (await c.status()).revision, enabled: false, allowedLogin: "" })).state).toBe("error");
    expect(await readFile(path, "utf8")).toBe(content); await c.close();
  }
  await chmod(path, 0o644);
  const unsafe = await createTailscaleServe(f.options);
  expect((await unsafe.status()).state).toBe("error"); await unsafe.close();
  await rm(path);
  const destination = join(f.directory, "foreign.json"); await writeFile(destination, "{}", { mode: 0o600 });
  await symlink(destination, path);
  const linked = await createTailscaleServe(f.options);
  expect((await linked.status()).state).toBe("error"); await linked.close();
  expect(f.calls).toEqual([]);
});
