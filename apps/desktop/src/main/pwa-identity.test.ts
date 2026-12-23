import { createHash } from "node:crypto";
import { request as httpRequest } from "node:http";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { pwaIdentitySchema, pwaIdentityStateSchema, pwaIdentityUpdateSchema } from "@promi/protocol";
import * as hostWire from "../../scripts/pwa-identity-wire.mjs";
import { createPwaIdentity } from "../../scripts/pwa-identity.mjs";
import { decodePng } from "../../scripts/pwa-icons.mjs";
import { createProductionBrowser, pageForGeneration } from "../../scripts/lifecycle-browser.mjs";
// Actual shared launcher authentication API has adjacent declarations.
import { PasswordGate, preparePasswordVerifier, createBrowserPasswordMiddleware, sessionCookie } from "../../scripts/password-auth.mjs";

// Real browser-host transport and scratch files; no Promi application/core is launched.
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
const sourceRoot = resolve(import.meta.dirname, "../renderer/public");
const changed = { name: "Promi Work", accentColor: "#2277cc", iconColor: null, loginBackgroundUrl: null };

async function fixture(sharedDirectory?: string, generation?: string) {
  const root = await mkdtemp(join(tmpdir(), "promi-pwa-identity-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const renderer = join(root, "renderer");
  await mkdir(join(renderer, "assets"), { recursive: true });
  await copyFile(join(sourceRoot, "assets/pwa-512.png"), join(renderer, "assets/pwa-512.png"));
  await copyFile(join(sourceRoot, "manifest.webmanifest"), join(renderer, "manifest.webmanifest"));
  const html = '<html><head><title>Promi</title><meta name="apple-mobile-web-app-title" content="Promi" /><link rel="manifest" href="./manifest.webmanifest" /><link rel="icon" href="/assets/logo.png" /><link rel="apple-touch-icon" href="/assets/apple-touch-icon.png" /></head></html>';
  await writeFile(join(renderer, "index.html"), html);
  const gate = new PasswordGate(preparePasswordVerifier({ PROMI_PROFILE_HOME: root, PROMI_PASSWORD: "scratch-pwa-password" }));
  let origin = "http://127.0.0.1";
  const directory = sharedDirectory ?? join(root, "pwa-identities");
  const authorized = (request: Parameters<ReturnType<typeof createPwaIdentity>["request"]>[0]) => gate.authorized(sessionCookie(request, false, origin));
  let observeGeneration: (() => void) | undefined;
  const options = { directory, origin: () => origin, rendererOutput: () => renderer, authorized, generation: () => { observeGeneration?.(); return generation; } };
  const identity = createPwaIdentity(options);
  const host = createProductionBrowser({
    origin: () => origin, rendererOutput: renderer, pwaIdentity: identity,
    // A transport-only fixture needs availability, not a collaborator cast or real core.
    getConnection: () => ({ httpOrigin: "http://127.0.0.1:1", webSocketUrl: "ws://127.0.0.1:1/pi", token: "scratch", serverId: "scratch" }),
    authorize: async () => true, passwordAuthorized: authorized,
    passwordMiddleware: createBrowserPasswordMiddleware(gate, { secure: false, origin: () => origin }),
    unsupportedReason: "Unit-test browser host",
  });
  origin += `:${await host.listen({ host: "127.0.0.1", port: 0 })}`;
  cleanup.push(() => host.close());
  const login = await fetch(`${origin}/__promi/login`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ password: "scratch-pwa-password" }) });
  const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
  expect(login.status).toBe(204);
  const read = async () => pwaIdentityStateSchema.parse(await (await fetch(`${origin}/__promi/pwa/identity`, { headers: { Cookie: cookie } })).json());
  const save = (value: unknown, headers = {}) => fetch(`${origin}/__promi/pwa/identity`, { method: "PUT", headers: { Cookie: cookie, Origin: origin, "Content-Type": "application/json", ...headers }, body: JSON.stringify(value) });
  return { origin, cookie, read, save, directory, root, renderer, identity, options, html,
    onGenerationRead: (listener: () => void) => { observeGeneration = listener; },
    setGeneration: (next: string) => { generation = next; },
  };
}

it("persists origin-specific app names/colors and serves consistent public metadata and real generated icons", async () => {
  const first = await fixture();
  const before = await first.read();
  expect(before.configured).toBe(false);
  expect(before.identity).toEqual({ name: "Promi", accentColor: "#f0803c", iconColor: null, loginBackgroundUrl: null });
  const savedResponse = await first.save({ identity: changed, expectedRevision: before.revision });
  expect(savedResponse.status).toBe(200);
  const saved = pwaIdentityStateSchema.parse(await savedResponse.json());
  expect(saved.configured).toBe(true);
  expect(saved.revision).not.toBe(before.revision);
  const manifest = await (await fetch(`${first.origin}/manifest.webmanifest`)).json();
  expect(manifest).toMatchObject({ name: "Promi Work", short_name: "Promi Work", id: "/", scope: "/", start_url: "/", display: "standalone" });
  expect(manifest.icons).toHaveLength(3);
  for (const icon of manifest.icons) {
    const response = await fetch(new URL(icon.src, first.origin));
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(Buffer.from(await response.arrayBuffer()).subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  }
  const page = await (await fetch(`${first.origin}/projects/test`)).text();
  expect(page).toContain('<title>Promi Work</title>');
  expect(page).toContain('rel="manifest" href="/manifest.webmanifest"');
  expect(page).toContain('apple-mobile-web-app-title" content="Promi Work"');
  expect(page).toContain("/__promi/pwa/icons/apple-touch-icon.png?v=");
  const legacyManifest = await (await fetch(`${first.origin}/__promi/assets/unmanaged/manifest.webmanifest`)).json();
  expect(legacyManifest).toEqual(manifest);
  expect((await fetch(`${first.origin}/__promi/assets/retired/manifest.webmanifest`)).status).toBe(410);
  expect((await fetch(`${first.origin}/manifest.webmanifest`)).status).toBe(200);
  const recreated = createPwaIdentity(first.options);
  expect(await recreated.manifest()).toMatchObject({ name: "Promi Work" });
  const second = await fixture(first.directory);
  expect((await second.read()).identity.name).toBe("Promi");
  expect((await first.read()).identity).toEqual(changed);
});

it("persists a login background per origin, serves only its presentation before login, and clears back to default", async () => {
  const host = await fixture();
  const url = "https://app.development.sage.fyi/sage_bg.webp";
  const before = await host.read();
  expect((await host.save({ identity: { ...before.identity, loginBackgroundUrl: url }, expectedRevision: before.revision })).status).toBe(200);
  const policyPage = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' data: blob:; script-src 'self'">`;
  expect(await host.identity.page(policyPage)).toContain("img-src 'self' data: blob: https://app.development.sage.fyi;");
  const presentation = await fetch(`${host.origin}/__promi/pwa/login`);
  expect(presentation.headers.get("cache-control")).toBe("no-store");
  expect(await presentation.json()).toEqual({ loginBackgroundUrl: url });
  expect((await fetch(`${host.origin}/__promi/pwa/identity`)).status).toBe(401);
  expect((await fetch(`${host.origin}/__promi/pwa/login`, { method: "POST" })).status).toBe(405);
  const path = join(host.directory, `${createHash("sha256").update(host.origin).digest("hex")}.json`);
  expect(JSON.parse(await readFile(path, "utf8")).loginBackgroundUrl).toBe(url);
  const other = await fixture(host.directory);
  expect(await (await fetch(`${other.origin}/__promi/pwa/login`)).json()).toEqual({ loginBackgroundUrl: null });
  const current = await host.read();
  expect((await host.save({ identity: { ...current.identity, loginBackgroundUrl: null }, expectedRevision: current.revision })).status).toBe(200);
  expect(await (await fetch(`${host.origin}/__promi/pwa/login`)).json()).toEqual({ loginBackgroundUrl: null });
  expect(await host.identity.page(policyPage)).not.toContain("https://app.development.sage.fyi");
});

it("reads existing name/icon files with the default login background", async () => {
  const host = await fixture();
  await mkdir(host.directory, { recursive: true });
  const path = join(host.directory, `${createHash("sha256").update(host.origin).digest("hex")}.json`);
  await writeFile(path, JSON.stringify({ name: "Existing", accentColor: "#aabbcc", iconColor: null }));
  expect((await host.read()).identity).toEqual({ name: "Existing", accentColor: "#aabbcc", iconColor: null, loginBackgroundUrl: null });
  expect(await (await fetch(`${host.origin}/__promi/pwa/login`)).json()).toEqual({ loginBackgroundUrl: null });
});

it("uses the saved accent or explicit icon hue without changing source assets", async () => {
  const host = await fixture();
  const source = await readFile(join(host.renderer, "assets/pwa-512.png"));
  const pixels = decodePng(source).pixels;
  const index = pixels.findIndex((value, index) => index % 4 === 0 && value > 60 && value > (pixels[index + 1] ?? 255) * 2 && pixels[index + 3] === 255);
  expect(index).toBeGreaterThanOrEqual(0);
  const initial = await host.read();
  await host.save({ identity: { ...changed, accentColor: "#0000ff" }, expectedRevision: initial.revision });
  const blue = decodePng(Buffer.from(await (await fetch(`${host.origin}/__promi/pwa/icons/pwa-512.png`)).arrayBuffer()));
  expect(blue.pixels[index + 2]).toBeGreaterThan(blue.pixels[index] ?? 255);
  const saved = await host.read();
  await host.save({ identity: { ...saved.identity, iconColor: "#00ff00" }, expectedRevision: saved.revision });
  const green = decodePng(Buffer.from(await (await fetch(`${host.origin}/__promi/pwa/icons/pwa-512.png`)).arrayBuffer()));
  expect(green.pixels[index + 1]).toBeGreaterThan(green.pixels[index + 2] ?? 255);
  expect(await readFile(join(host.renderer, "assets/pwa-512.png"))).toEqual(source);
  expect(await createPwaIdentity(host.options).manifest()).toMatchObject({ name: changed.name });
});

it("requires login, same-origin JSON, schema validation, and revision checks before saving", async () => {
  const host = await fixture();
  const before = await host.read();
  const input = { identity: changed, expectedRevision: before.revision };
  expect((await fetch(`${host.origin}/__promi/pwa/identity`)).status).toBe(401);
  expect((await fetch(`${host.origin}/__promi/pwa/identity`, { method: "PUT", headers: { Origin: host.origin, "Content-Type": "application/json" }, body: JSON.stringify(input) })).status).toBe(401);
  expect((await host.save(input, { Origin: "https://evil.example" })).status).toBe(403);
  expect((await host.save(input, { "Content-Type": "text/plain" })).status).toBe(403);
  expect((await host.save({ ...input, identity: { ...changed, name: " " } })).status).toBe(400);
  expect((await host.save({ ...input, identity: { ...changed, iconColor: "url(evil)" } })).status).toBe(400);
  expect((await host.save({ ...input, extra: true })).status).toBe(400);
  const responses = await Promise.all([host.save(input), host.save({ ...input, identity: { ...changed, name: "Other" } })]);
  expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
  expect((await host.save(input)).status).toBe(409);
});

it("escapes metadata and refuses unreadable state without overwriting it", async () => {
  const host = await fixture();
  const before = await host.read();
  expect((await host.save({ identity: { ...changed, name: 'Work <& "test">' }, expectedRevision: before.revision })).status).toBe(200);
  const page = await host.identity.page(pageForGeneration(host.html, "second-generation"));
  expect(page).toContain("Work &lt;&amp; &quot;test&quot;&gt;");
  expect(page).toContain('rel="manifest" href="/manifest.webmanifest"');
  const filename = join(host.directory, `${createHash("sha256").update(host.origin).digest("hex")}.json`);
  await writeFile(filename, "broken-json");
  expect((await fetch(`${host.origin}/__promi/pwa/identity`, { headers: { Cookie: host.cookie } })).status).toBe(503);
  expect((await host.save({ identity: changed, expectedRevision: before.revision })).status).toBe(503);
  expect(await readFile(filename, "utf8")).toBe("broken-json");
  expect(await host.identity.page(host.html)).toContain("<title>Promi</title>");
});

it("blocks stale supervised pages from mutating identity", async () => {
  const host = await fixture(undefined, "current");
  const before = await host.read();
  const input = { identity: changed, expectedRevision: before.revision };
  expect((await host.save(input, { "X-Promi-Generation": "old" })).status).toBe(409);
  expect((await host.read()).configured).toBe(false);
  expect((await host.save(input, { "X-Promi-Generation": "current" })).status).toBe(200);
});

it("rechecks page generation after a delayed request body before publishing settings", async () => {
  const host = await fixture(undefined, "old");
  const before = await host.read();
  const body = JSON.stringify({ identity: changed, expectedRevision: before.revision });
  const admitted = new Promise<void>((done) => host.onGenerationRead(done));
  let sendRest: (() => void) | undefined;
  const result = new Promise<number>((done, fail) => {
    const request = httpRequest(`${host.origin}/__promi/pwa/identity`, {
      method: "PUT", headers: { Cookie: host.cookie, Origin: host.origin, "Content-Type": "application/json", "X-Promi-Generation": "old" },
    }, (response) => { response.resume(); response.on("end", () => done(response.statusCode ?? 0)); });
    request.on("error", fail);
    request.write(body.slice(0, 10));
    sendRest = () => request.end(body.slice(10));
  });
  await admitted;
  host.setGeneration("new");
  if (!sendRest) throw new Error("Missing scratch request");
  sendRest();
  expect(await result).toBe(409);
  expect((await host.read()).configured).toBe(false);
});

describe("plain-Node and protocol identity contracts", () => {
  for (const value of [changed, { name: "Legacy", accentColor: "#aabbcc", iconColor: null }, ...["https://example.com/image.webp", "http://localhost/image.png", "javascript:alert(1)", "data:image/png;base64,eA==", "file:///tmp/image.png", "https://user:password@example.com/image.png", "not a URL"].map((loginBackgroundUrl) => ({ ...changed, loginBackgroundUrl })), { ...changed, name: "  Work  ", iconColor: "#AABBCC" }, { ...changed, name: "" }, { ...changed, name: "x".repeat(65) }, { ...changed, name: "x\n" }, { ...changed, accentColor: "#abc" }, { ...changed, extra: 1 }]) {
    it(`agrees on ${JSON.stringify(value)}`, () => {
      const host = hostWire.pwaIdentitySchema.safeParse(value);
      const protocol = pwaIdentitySchema.safeParse(value);
      expect(host.success).toBe(protocol.success);
      if (host.success && protocol.success) expect(host.data).toEqual(protocol.data);
    });
  }
  it("agrees on revisioned read/write envelopes", () => {
    const revision = "a".repeat(64);
    const state = { identity: changed, revision, configured: true };
    const update = { identity: changed, expectedRevision: revision };
    expect(hostWire.pwaIdentityStateSchema.parse(state)).toEqual(pwaIdentityStateSchema.parse(state));
    expect(hostWire.pwaIdentityUpdateSchema.parse(update)).toEqual(pwaIdentityUpdateSchema.parse(update));
  });
});
