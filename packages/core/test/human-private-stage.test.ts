/** SOURCE ONLY — ALL UNRUN. Real HTTP, PasswordGate/scrypt, ProfileLock factory,
 * conversion Owner, parsers and age worker. Synthetic scratch passwords/DATA only.
 * No fake owner/codec/lease/approval and no application, provider or account startup. */
import fs from "node:fs";
import { scryptSync } from "node:crypto";
import { createServer, request as httpRequest, type Server } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { claimNativeProfile, assertNativeProfile, acquireNativeLauncherProfile } from "../src/core/prompts/profile.js";
import { acquireNativeVaultConversionStage } from "../src/core/vault/stage-owner.js";
import { openHumanPrivateStage, humanPrivatePaths } from "../src/core/vault/human-private-stage.js";
import { CredentialVault, parseVaultEnvelope } from "../src/core/vault/store.js";
import { WorkerVaultCodec } from "../src/core/vault/codec.js";
import { NativeVault } from "../src/core/vault/vault.js";
import { VAULT_CONVERSION_FENCE, readNativeAdmission } from "../src/core/chats/admission.js";
import { ProductConfigStore } from "../src/core/config/store.js";
import { PrivateCredentialSlots } from "../src/core/vault/private-slots.js";
import { NativeModelAuth } from "../src/core/models/auth.js";
import { driftVerifier, verifierDrifts } from "./human-private-verifier-cases.js";

const HOST = "synthetic-host-login-password";
const SOURCE = "synthetic-source-vault-password";
const DEST = "synthetic-destination-password";
const SECRET = "SYNTHETIC-ENTRY-NOT-AN-ACCOUNT";
const BASE = "/__humanprivate";
const cleanup: Array<() => unknown | Promise<unknown>> = [];
afterEach(async () => {
  vi.restoreAllMocks(); syncBuiltinESMExports();
  for (const close of cleanup.splice(0).reverse()) await close();
});
async function fixture() {
  const base = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "human-private-stage-")));
  cleanup.push(() => fs.rmSync(base, { recursive: true, force: true }));
  const home = join(base, "home"), requestedRoot = join(base, "copy");
  fs.mkdirSync(home, { mode: 0o700 }); fs.mkdirSync(requestedRoot, { mode: 0o700 });
  const paths = humanPrivatePaths(requestedRoot, home);
  expect(paths.root).toBe(requestedRoot);
  const protectedRoots = [join(base, "source"), join(base, "control"), join(base, "production")];
  for (const dir of protectedRoots) fs.mkdirSync(dir, { mode: 0o700 });
  const lock = claimNativeProfile(paths);
  fs.mkdirSync(paths.agentDir, { mode: 0o700 });
  const archive = join(paths.root, "private-legacy-archive", "profile");
  fs.mkdirSync(archive, { recursive: true, mode: 0o700 });
  const source = join(archive, "credentials.age.json");
  const codec = new WorkerVaultCodec(new URL("./fixtures/vault-age-worker.mjs", import.meta.url));
  const vault = new CredentialVault({ path: source, codec });
  try {
    await vault.setup(SOURCE);
    await vault.create({ key: "fixture.api_key", value: SECRET, expectedRevision: 0 });
    await vault.bind("synthetic-legacy-consumer", "{{fixture.api_key}}", 1);
  } finally { vault.close(); }
  const sourceBytes = fs.readFileSync(source);
  const config = '{"version":4,"configs":{"core.private_credentials":{"schemaVersion":1,"revision":37,"value":{"references":{"model:openai":"{{fixture.api_key}}"}}}}}\n';
  fs.writeFileSync(paths.configFile, config, { mode: 0o600 });
  fs.writeFileSync(join(archive, "config.json"), config, { mode: 0o600 });
  // Authorized copied verifier DATA — not an old gate/session or host approval substitute.
  const salt = "1234567890abcdef1234567890abcdef";
  const verifier = { version: 1, salt, hash: scryptSync(HOST, Buffer.from(salt, "hex"), 32,
    { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString("hex") };
  fs.writeFileSync(join(paths.root, "password-verifier.json"), JSON.stringify(verifier), { mode: 0o600 });
  lock.release();
  return { paths, requestedRoot, protectedRoots, source, sourceBytes, config };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
type Stage = ReturnType<typeof openHumanPrivateStage>;
async function host(f: Fixture, recover = false) {
  let stage: Stage | undefined;
  const server = createServer((req, res) => {
    if (!stage) { res.writeHead(503); res.end(); return; }
    void stage.handle(req, res).catch(() => {
      // A genuine lost-claim close may reject AFTER its fixed response was sent.
      // Match the launcher's private failure boundary without a second header write.
      if (!res.headersSent) res.writeHead(503, { "Cache-Control": "no-store" });
      if (!res.writableEnded && !res.destroyed) res.end();
      void stage?.close().catch(() => undefined);
    });
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("scratch listener missing");
  const origin = `http://127.0.0.1:${address.port}`;
  try { stage = openHumanPrivateStage({ ...f, origin, recover }); }
  catch (error) { await stop(server); throw error; }
  const owned = stage;
  cleanup.push(async () => { try { await owned.close(); } catch { /* Lock-loss tests preserve the replacement. */ } await stop(server); });
  const jar = new Map<string, string>();
  let csrf = "";
  async function send(method: string, path: string, value?: unknown, headers: Record<string, string> = {}) {
    const text = value === undefined ? undefined : JSON.stringify(value);
    const result = await new Promise<{ status: number; text: string; headers: import("node:http").IncomingHttpHeaders }>((done, reject) => {
      const req = httpRequest(origin + path, { method, headers: {
        Origin: origin, "Content-Type": "application/json", "X-Promi-Private-CSRF": csrf,
        Cookie: [...jar].map(([key, val]) => `${key}=${val}`).join("; "), ...headers,
      } }, response => {
        const chunks: Buffer[] = [];
        response.on("data", chunk => chunks.push(chunk));
        response.on("end", () => done({ status: response.statusCode!, text: Buffer.concat(chunks).toString(), headers: response.headers }));
      });
      req.on("error", reject); req.end(text);
    });
    for (const set of result.headers["set-cookie"] ?? []) {
      const pair = set.split(";")[0]!; const index = pair.indexOf("="); jar.set(pair.slice(0, index), pair.slice(index + 1));
    }
    expect(result.headers["cache-control"]).toContain("no-store");
    for (const secret of [HOST, SOURCE, DEST, SECRET]) expect(result.text).not.toContain(secret);
    return result;
  }
  async function page() {
    const result = await send("GET", BASE + "/");
    csrf = jar.get("promi-humanprivate-csrf")!;
    expect(csrf).toMatch(/^[A-Za-z0-9_-]+$/u);
    expect(result.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    return result;
  }
  async function login() {
    await page(); const result = await send("POST", BASE + "/login", { password: HOST });
    expect(result.status).toBe(204);
    expect(result.headers["set-cookie"]?.join()).toContain("HttpOnly; SameSite=Strict");
    const reviewed = await send("GET", BASE + "/review"); expect(reviewed.status).toBe(200);
    const verifier = JSON.parse(fs.readFileSync(join(f.requestedRoot, "password-verifier.json"), "utf8"));
    expect(reviewed.text).not.toContain(verifier.salt); expect(reviewed.text).not.toContain(verifier.hash);
    expect(reviewed.text).not.toContain("password-verifier");
    const review = JSON.parse(reviewed.text) as { id: string; consent: string; profile: string; snapshot: Record<string, string | null> };
    return { action: "convert", review: review.id, consent: review.consent, sourcePassword: SOURCE, destinationPassword: DEST };
  }
  return { origin, stage: owned, jar, send, page, login };
}
async function stop(server: Server) { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); }

it("refuses absent/invalid verifier, overlap, active core and retained launcher without adoption or writes", async () => {
  const f = await fixture(), origin = "http://127.0.0.1:47123";
  const open = () => openHumanPrivateStage({ ...f, origin, recover: false });
  const verifierPath = join(f.paths.root, "password-verifier.json"), verifier = fs.readFileSync(verifierPath);
  fs.unlinkSync(verifierPath); expect(open).toThrow();
  fs.writeFileSync(verifierPath, '{"version":1,"salt":"bad","hash":"bad"}', { mode: 0o600 }); expect(open).toThrow();
  fs.writeFileSync(verifierPath, verifier);
  expect(() => openHumanPrivateStage({ ...f, protectedRoots: [f.paths.root, ...f.protectedRoots], origin, recover: false })).toThrow();
  const core = claimNativeProfile(f.paths); try { expect(open).toThrow(); } finally { core.release(); }
  const launcher = acquireNativeLauncherProfile(f.paths); try { expect(open).toThrow(); } finally { launcher.release(); }
  expect(fs.existsSync(f.paths.vaultFile)).toBe(false);
  expect(fs.existsSync(join(f.paths.root, VAULT_CONVERSION_FENCE))).toBe(false);
  expect(fs.readFileSync(f.source)).toEqual(f.sourceBytes);
}, 300_000);

it("requires a new genuine login, rejects old app cookies, cross-origin/CSRF/URL/body extras and reflects no submitted secrets", async () => {
  const f = await fixture(), h = await host(f);
  h.jar.set("promi-session-47123", "synthetic-old-app-cookie");
  expect((await h.send("GET", BASE + "/review")).status).toBe(401);
  await h.page();
  expect((await h.send("POST", BASE + "/login", { password: HOST }, { Host: "evil.invalid" })).status).toBe(403);
  const forbiddenHeaders: Array<Record<string, string>> = [{ Origin: "https://evil.invalid" }, { "X-Promi-Private-CSRF": "bad" }, { Cookie: "" }];
  for (const headers of forbiddenHeaders) {
    expect((await h.send("POST", BASE + "/login", { password: HOST }, headers)).status).toBe(403);
  }
  expect((await h.send("POST", BASE + "/login?password=synthetic-query-canary", { password: HOST })).status).toBe(404);
  expect((await h.send("POST", BASE + "/login", { password: HOST, unknown: SOURCE })).status).toBe(400);
  expect((await h.send("POST", BASE + "/login", { password: "synthetic-wrong-host" })).status).toBe(401);
  const action = await h.login();
  expect((await h.send("POST", BASE + "/convert", { ...action, unknown: SECRET })).status).toBe(400);
  expect((await h.send("POST", BASE + "/convert", { ...action, review: "stale" })).status).toBe(409);
  expect((await h.send("POST", BASE + "/convert", { ...action, consent: "yes" })).status).toBe(400);
  expect((await h.send("POST", "/app/vault/unlock", { password: SOURCE })).status).toBe(404);
  expect(fs.existsSync(f.paths.vaultFile)).toBe(false);
  await h.stage.close();
  // A second actual gate on a new standalone host never inherits the old session.
  const next = await host(f); next.jar.set("promi-humanprivate-session", h.jar.get("promi-humanprivate-session")!);
  expect((await next.send("GET", BASE + "/review")).status).toBe(401);
}, 300_000);

it("uses actual PasswordGate failure rate admission without verifier rotation or cookies on failure", async () => {
  const f = await fixture(), before = fs.readFileSync(join(f.paths.root, "password-verifier.json")), h = await host(f);
  await h.page();
  for (let index = 0; index < 5; index++) expect((await h.send("POST", BASE + "/login", { password: "synthetic-wrong" })).status).toBe(401);
  expect((await h.send("POST", BASE + "/login", { password: HOST })).status).toBe(401);
  expect(h.jar.has("promi-humanprivate-session")).toBe(false);
  expect(fs.readFileSync(join(f.paths.root, "password-verifier.json"))).toEqual(before);
}, 300_000);

it("authenticates source, performs exactly one actual conversion and leaves new-ID locked with no grants or config remapping", async () => {
  const f = await fixture(), h = await host(f), action = await h.login();
  const result = await h.send("POST", BASE + "/convert", action); expect(result.status).toBe(200);
  expect(JSON.parse(result.text).state).toBe("locked"); await h.stage.whenClosed;
  expect((await h.send("POST", BASE + "/convert", action)).status).toBe(403);
  expect(fs.readFileSync(f.source)).toEqual(f.sourceBytes);
  expect(fs.readFileSync(f.paths.configFile, "utf8")).toBe(f.config);
  const output = parseVaultEnvelope(fs.readFileSync(f.paths.vaultFile, "utf8"));
  expect(output.vaultId).not.toBe(parseVaultEnvelope(f.sourceBytes.toString()).vaultId);
  expect(output.hardwareCapsule).toBeUndefined();
  expect(readNativeAdmission(f.paths.root)).toMatchObject({ version: 2, vaultId: output.vaultId });
  const lock = claimNativeProfile(f.paths), vault = new NativeVault({ path: f.paths.vaultFile });
  try {
    expect((await vault.status()).state).toBe("locked");
    await vault.unlockWithPassword(DEST, (await vault.status()).epoch);
    expect((await vault.list()).entries[0]!.usedBy).toEqual([]);
    const config = new ProductConfigStore(f.paths), slots = new PrivateCredentialSlots(config); slots.attach(vault);
    const auth = new NativeModelAuth(config, slots);
    try {
      expect(auth.selected("openai")).toBe(true);
      await expect(auth.capture(auth.catalog("openai")[0]!)).rejects.toThrow();
    } finally { auth.close(); config.close(); }
    await expect(vault.acquireBoundUse("synthetic-legacy-consumer", "{{fixture.api_key}}")).rejects.toMatchObject({ code: "UNBOUND" });
  } finally { vault.close(); lock.release(); }
}, 300_000);

it.each(["cancel", "teardown", "lock-lost", "source-aba", "config-aba"] as const)("one inflight real KDF is never queued twice; %s fences late publication", async kind => {
  const f = await fixture(), h = await host(f), action = await h.login();
  const original = WorkerVaultCodec.prototype.openWithPassword;
  let started!: () => void;
  const duringKdf = new Promise<void>(done => { started = done; });
  let calls = 0;
  vi.spyOn(WorkerVaultCodec.prototype, "openWithPassword").mockImplementation(function(this: WorkerVaultCodec, password, capsule) {
    const actual = original.call(this, password, capsule); calls++; started(); return actual;
  });
  const pending = h.send("POST", BASE + "/convert", action); await duringKdf;
  expect((await h.send("POST", BASE + "/convert", action)).status).toBe(409);
  if (kind === "cancel") expect((await h.send("POST", BASE + "/cancel", {})).status).toBe(200);
  if (kind === "teardown") await h.stage.close();
  if (["lock-lost", "source-aba", "config-aba"].includes(kind)) {
    const path = kind === "lock-lost" ? join(f.paths.coreLockDir, "owner.json") : kind === "source-aba" ? f.source : f.paths.configFile;
    fs.writeFileSync(path + ".synthetic-replacement", fs.readFileSync(path), { mode: 0o600 }); fs.renameSync(path + ".synthetic-replacement", path);
  }
  expect((await pending).status).toBe(409);
  expect(calls).toBe(1);
  expect(fs.existsSync(f.paths.vaultFile)).toBe(false);
  expect(fs.existsSync(join(f.paths.root, VAULT_CONVERSION_FENCE))).toBe(true);
  expect(() => assertNativeProfile(f.paths)).toThrow();
  expect(fs.readFileSync(f.source)).toEqual(f.sourceBytes);
}, 300_000);

it("wrong source password closes and fences; only explicit genuine-factory private recovery can retry", async () => {
  const f = await fixture(), h = await host(f), action = await h.login();
  expect((await h.send("POST", BASE + "/convert", { ...action, sourcePassword: "synthetic-wrong-source" })).status).toBe(409);
  await h.stage.whenClosed;
  expect(() => claimNativeProfile(f.paths)).toThrow();
  expect(() => acquireNativeLauncherProfile(f.paths)).toThrow();
  expect(() => acquireNativeVaultConversionStage(f.paths, false, f.requestedRoot)).toThrow();
  const recovery = await host(f, true), retry = await recovery.login();
  expect(JSON.parse((await recovery.send("GET", BASE + "/review")).text).actions).toEqual(["convert"]);
  expect((await recovery.send("POST", BASE + "/convert", { action: "finish-sealed-recovery", review: retry.review, consent: retry.consent })).status).toBe(400);
  expect((await recovery.send("POST", BASE + "/convert", retry)).status).toBe(200);
  expect(readNativeAdmission(f.paths.root).version).toBe(2);
}, 300_000);

it.each(verifierDrifts)("fixed verifier %s drift denies both stale login and old-session review", async kind => {
  for (const authenticated of [false, true]) {
    const f = await fixture(), h = await host(f);
    if (authenticated) await h.login(); else await h.page();
    const before = await h.send("GET", BASE + "/");
    const verifier = join(f.requestedRoot, "password-verifier.json");
    const oldBytes = fs.readFileSync(verifier).toString();
    driftVerifier(verifier, kind);
    const result = authenticated ? await h.send("GET", BASE + "/review") : await h.send("POST", BASE + "/login", { password: HOST });
    expect(result.status).toBe(409); await h.stage.whenClosed;
    expect(result.text).not.toContain(oldBytes);
    expect(before.text).not.toContain(oldBytes);
    expect((await h.send("POST", BASE + "/login", { password: HOST })).status).toBe(403);
    expect(fs.existsSync(f.paths.vaultFile)).toBe(false);
    expect(fs.existsSync(join(f.requestedRoot, VAULT_CONVERSION_FENCE))).toBe(false);
    expect(fs.existsSync(f.paths.coreLockDir)).toBe(false);
  }
}, 300_000);

it.each(["worker", "publication"] as const)("verifier inode drift at actual %s continuation revokes old session and prevents active Vault publication", async boundary => {
  const f = await fixture(), h = await host(f), action = await h.login();
  const verifier = join(f.requestedRoot, "password-verifier.json");
  let changed = false;
  if (boundary === "worker") {
    const open = WorkerVaultCodec.prototype.openWithPassword;
    vi.spyOn(WorkerVaultCodec.prototype, "openWithPassword").mockImplementation(function(this: WorkerVaultCodec, password, capsule) {
      const actual = open.call(this, password, capsule);
      if (!changed) { changed = true; driftVerifier(verifier, "same-byte-aba"); }
      return actual;
    });
  } else {
    const open = fs.openSync, sync = fs.fsyncSync;
    const names = new Map<number, string>();
    vi.spyOn(fs, "openSync").mockImplementation((...args: Parameters<typeof fs.openSync>) => {
      const fd = open(...args); names.set(fd, String(args[0])); return fd;
    });
    vi.spyOn(fs, "fsyncSync").mockImplementation(fd => {
      sync(fd);
      const pending = join(f.requestedRoot, VAULT_CONVERSION_FENCE);
      if (!changed && names.get(fd)?.includes(".native-model-") && fs.existsSync(pending)
        && JSON.parse(fs.readFileSync(pending, "utf8")).stage === "sealed" && !fs.existsSync(f.paths.vaultFile)) {
        changed = true; driftVerifier(verifier, "same-byte-aba");
      }
    }); syncBuiltinESMExports();
  }
  expect((await h.send("POST", BASE + "/convert", action)).status).toBe(409);
  await h.stage.whenClosed;
  expect(changed).toBe(true);
  expect(fs.existsSync(f.paths.vaultFile)).toBe(false);
  expect(fs.existsSync(join(f.requestedRoot, VAULT_CONVERSION_FENCE))).toBe(true);
  expect((await h.send("GET", BASE + "/review")).status).toBe(403);
  expect(fs.readFileSync(f.source)).toEqual(f.sourceBytes);
  expect(() => claimNativeProfile(f.paths)).toThrow();
}, 300_000);

it("verifier drift at final durable admission gives no success certificate and never rolls committed v2 back", async () => {
  const f = await fixture(), h = await host(f), action = await h.login();
  const open = fs.openSync, sync = fs.fsyncSync, names = new Map<number, string>();
  let changed = false;
  vi.spyOn(fs, "openSync").mockImplementation((...args: Parameters<typeof fs.openSync>) => {
    const fd = open(...args); names.set(fd, String(args[0])); return fd;
  });
  vi.spyOn(fs, "fsyncSync").mockImplementation(fd => {
    sync(fd);
    if (!changed && names.get(fd) === f.requestedRoot && fs.existsSync(f.paths.vaultFile)
      && !fs.existsSync(join(f.requestedRoot, VAULT_CONVERSION_FENCE))) {
      changed = true; driftVerifier(join(f.requestedRoot, "password-verifier.json"), "mode");
    }
  }); syncBuiltinESMExports();
  expect((await h.send("POST", BASE + "/convert", action)).status).toBe(409);
  await h.stage.whenClosed;
  expect(changed).toBe(true);
  expect(readNativeAdmission(f.requestedRoot).version).toBe(2);
  expect(parseVaultEnvelope(fs.readFileSync(f.paths.vaultFile, "utf8")).vaultId).not.toBe(parseVaultEnvelope(f.sourceBytes.toString()).vaultId);
  expect(fs.readFileSync(f.source)).toEqual(f.sourceBytes);
  expect((await h.send("GET", BASE + "/review")).status).toBe(403);
}, 300_000);

it("sealed receipt recovery uses the same factory and exact action consent, not a claim bypass or old ciphertext proof", async () => {
  const f = await fixture(), h = await host(f), action = await h.login();
  const rename = fs.renameSync;
  const spy = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
    rename(from, to); if (to === f.paths.vaultFile) throw new Error("SYNTHETIC-AFTER-RENAME");
  }); syncBuiltinESMExports();
  expect((await h.send("POST", BASE + "/convert", action)).status).toBe(409);
  await h.stage.whenClosed; spy.mockRestore(); syncBuiltinESMExports();
  expect(() => claimNativeProfile(f.paths)).toThrow();
  const sealed = fs.readFileSync(f.paths.vaultFile);
  fs.writeFileSync(f.paths.vaultFile, f.sourceBytes);
  // No legal action exists for a positive receipt with substituted old output.
  await expect(host(f, true)).rejects.toThrow();
  expect(fs.existsSync(join(f.paths.root, VAULT_CONVERSION_FENCE))).toBe(true);
  fs.writeFileSync(f.paths.vaultFile, sealed);
  const recovery = await host(f, true), reviewed = await recovery.login();
  expect(JSON.parse((await recovery.send("GET", BASE + "/review")).text).actions).toEqual(["finish-sealed-recovery"]);
  expect((await recovery.send("POST", BASE + "/convert", reviewed)).status).toBe(400);
  const finish = { action: "finish-sealed-recovery", review: reviewed.review, consent: reviewed.consent };
  expect((await recovery.send("POST", BASE + "/convert", { ...finish, sourcePassword: SOURCE })).status).toBe(400);
  expect((await recovery.send("POST", BASE + "/convert", finish)).status).toBe(200);
  expect(readNativeAdmission(f.paths.root).version).toBe(2);
}, 300_000);
