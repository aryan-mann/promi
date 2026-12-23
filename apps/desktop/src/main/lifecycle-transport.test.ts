import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createProductionBrowser } from "../../scripts/lifecycle-browser.mjs";
import { createLifecycleControl } from "../../scripts/lifecycle-control.mjs";
import { createLifecycleSupervisor } from "../../scripts/lifecycle-supervisor.mjs";
import { supervisorStatusSchema, supervisorDiagnosticsSchema } from "@promi/protocol";
// Actual shared launcher authentication API has adjacent declarations.
import { PasswordGate, preparePasswordVerifier, createBrowserPasswordMiddleware, sessionCookie } from "../../scripts/password-auth.mjs";

// Transport units use real sockets and real private supervisor state, without starting a core.
const cleanups: Array<() => Promise<void>> = [];
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((close) => close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function resetRequest(origin: string, request: string) {
  const url = new URL(origin);
  await new Promise<void>((done, fail) => {
    const socket = createConnection({ host: url.hostname, port: Number(url.port) }, () => {
      socket.write(request);
      setImmediate(() => socket.resetAndDestroy());
    });
    socket.once("error", fail);
    // Let the server process the failed write before issuing the availability check.
    socket.once("close", () => setImmediate(done));
  });
}

it("keeps the host available when reconnecting clients reset rejected WebSocket handshakes", async () => {
  let origin = "http://127.0.0.1";
  const host = createProductionBrowser({
    getConnection: () => undefined, rendererOutput: "/unused", origin: () => origin,
    authorize: async () => true,
    passwordMiddleware: (_request, _response, next) => next(), passwordAuthorized: () => true,
    unsupportedReason: "Unmanaged local host",
  });
  cleanups.push(() => host.close());
  origin += `:${await host.listen({ host: "127.0.0.1", port: 0 })}`;
  for (const path of ["/pi", "/app/socket.io", "/unknown"]) {
    for (let attempt = 0; attempt < 10; attempt++) {
      await resetRequest(origin, `GET ${path} HTTP/1.1\r\nHost: ${new URL(origin).host}\r\nOrigin: ${origin}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`);
    }
  }
  const status = await fetch(`${origin}/__promi/lifecycle`);
  expect(status.status).toBe(200);
  expect(await status.json()).toMatchObject({ supported: false });
  expect((await fetch(origin)).status).toBe(503);
  await Promise.all([host.close(), host.close()]);
});

it("survives aborted private control bodies and leaves lifecycle state unchanged", async () => {
  const root = await mkdtemp(join(tmpdir(), "promi-control-unit-"));
  roots.push(root);
  const supervisor = await createLifecycleSupervisor({ root: join(root, "lifecycle"), profileRoot: root, repositoryRoot: resolve(import.meta.dirname, "../../../..") });
  cleanups.push(() => supervisor.close());
  const control = await createLifecycleControl(supervisor, "scratch-control-key");
  cleanups.push(() => control.close());
  const before = supervisor.status();
  for (let attempt = 0; attempt < 10; attempt++) {
    await resetRequest(control.origin, `POST /confirm HTTP/1.1\r\nHost: ${new URL(control.origin).host}\r\nX-Promi-Lifecycle-Key: scratch-control-key\r\nContent-Type: application/json\r\nContent-Length: 200\r\n\r\n{"confirmation":`);
  }
  const status = await fetch(`${control.origin}/status`, { headers: { "X-Promi-Lifecycle-Key": "scratch-control-key" } });
  expect(status.status).toBe(200);
  expect(await status.json()).toEqual(before);
  await Promise.all([control.close(), control.close(), supervisor.close(), supervisor.close()]);
});

it("keeps a recovery fence and the original failure explanation across relaunch", async () => {
  const root = await mkdtemp(join(tmpdir(), "promi-recovery-unit-"));
  roots.push(root);
  const lifecycleRoot = join(root, "lifecycle");
  await mkdir(lifecycleRoot, { mode: 0o700 });
  const original = { supported: true, generation: null, rollbackAvailable: false, job: {
    id: "interrupted", action: "rebuild", phase: "failed", error: "Replacement health check failed.",
    createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString(), logs: [],
  } };
  await writeFile(join(lifecycleRoot, "status.json"), JSON.stringify(original), { mode: 0o600 });
  await writeFile(join(lifecycleRoot, "recovery-required.json"), '{"recoveryRequired":true}', { mode: 0o600 });
  const supervisor = await createLifecycleSupervisor({ root: lifecycleRoot, profileRoot: root, repositoryRoot: resolve(import.meta.dirname, "../../../..") });
  cleanups.push(() => supervisor.close());
  await supervisor.initialize();
  expect(supervisor.status().job?.error).toContain(original.job.error);
  expect(supervisor.inspect()).toMatchObject({ recoveryRequired: true, availableActions: ["rebuild"] });
  expect(supervisor.connection()).toBeUndefined();
  expect(JSON.parse(await readFile(join(lifecycleRoot, "recovery-required.json"), "utf8"))).toEqual({ recoveryRequired: true });
});

it("fresh initialization passes an old recovery fence and unreadable build metadata to prepare local source", async () => {
  const root = await mkdtemp(join(tmpdir(), "promi-fresh-unit-"));
  roots.push(root);
  const lifecycleRoot = join(root, "lifecycle");
  const repository = join(root, "repository");
  await mkdir(join(lifecycleRoot, "slots"), { recursive: true, mode: 0o700 });
  await mkdir(repository);
  await writeFile(join(lifecycleRoot, "slots/current.json"), "malformed saved build pointer");
  await writeFile(join(lifecycleRoot, "recovery-required.json"), '{"recoveryRequired":true}');
  await writeFile(join(root, "promi.sqlite"), "profile data stays");
  await writeFile(join(repository, "package.json"), '{"name":"fresh-fixture","private":true}');
  // Stop source capture deterministically before any install/compiler/core runs.
  await symlink(join(repository, "package.json"), join(repository, "unsupported-source-link"));
  const owner = await createLifecycleSupervisor({ root: lifecycleRoot, profileRoot: root, repositoryRoot: repository });
  cleanups.push(() => owner.close());
  expect(owner.inspect().recoveryRequired).toBe(true);
  await owner.initialize({ rebuild: true });
  expect(owner.inspect().job).toMatchObject({ failureKind: "checkout", summary: expect.stringContaining("Symlinked source"), logTail: expect.any(Array) });
  const aside = (await readdir(lifecycleRoot)).find(name => name.startsWith("slots.recovery-"));
  expect(aside).toBeDefined();
  expect(await readFile(join(lifecycleRoot, aside!, "current.json"), "utf8")).toBe("malformed saved build pointer");
  expect(await readFile(join(root, "promi.sqlite"), "utf8")).toBe("profile data stays");
  expect(owner.connection()).toBeUndefined();
  expect(JSON.parse(await readFile(join(lifecycleRoot, "recovery-required.json"), "utf8"))).toEqual({ recoveryRequired: true });
});

it("fresh initialization keeps the saved build pointer intact while another profile writer is live", async () => {
  const root = await mkdtemp(join(tmpdir(), "promi-fresh-owner-unit-"));
  roots.push(root);
  const lifecycleRoot = join(root, "lifecycle");
  await mkdir(join(lifecycleRoot, "slots"), { recursive: true, mode: 0o700 });
  await writeFile(join(lifecycleRoot, "slots/current.json"), "saved state must stay");
  await mkdir(join(root, "core.lock"));
  await writeFile(join(root, "core.lock/owner.json"), JSON.stringify({ version: 1, pid: process.pid, token: "scratch-owner" }));
  const owner = await createLifecycleSupervisor({ root: lifecycleRoot, profileRoot: root, repositoryRoot: root });
  cleanups.push(() => owner.close());
  await owner.initialize({ rebuild: true });
  expect(owner.inspect()).toMatchObject({ profileOwner: { pid: process.pid }, availableActions: ["rebuild"], job: { failureKind: "profile_in_use" } });
  expect(await readFile(join(lifecycleRoot, "slots/current.json"), "utf8")).toBe("saved state must stay");
  expect(owner.connection()).toBeUndefined();
});

it("serves recovery and diagnostics before initialization and after saved build metadata cannot be read", async () => {
  const root = await mkdtemp(join(tmpdir(), "promi-recovery-page-unit-"));
  roots.push(root);
  const lifecycleRoot = join(root, "lifecycle");
  await mkdir(join(lifecycleRoot, "slots"), { recursive: true, mode: 0o700 });
  await writeFile(join(lifecycleRoot, "slots/current.json"), '{"version":999}', { mode: 0o600 });
  const repository = join(root, "repository");
  await mkdir(repository);
  await writeFile(join(repository, "package.json"), "{}");
  await symlink(join(repository, "package.json"), join(repository, "broken-source"));
  const owner = await createLifecycleSupervisor({ root: lifecycleRoot, profileRoot: root, repositoryRoot: repository });
  cleanups.push(() => owner.close());
  let origin = "http://127.0.0.1";
  const host = createProductionBrowser({ supervisor: owner, getConnection: () => undefined, rendererOutput: "/nonexistent",
    origin: () => origin, authorize: async () => true, passwordMiddleware: (_request, _response, next) => next(),
    passwordAuthorized: () => true, unsupportedReason: "" });
  cleanups.push(() => host.close());
  origin += `:${await host.listen({ host: "127.0.0.1", port: 0 })}`;
  expect((await fetch(`${origin}/__supervisor`)).status).toBe(200);
  expect((await fetch(`${origin}/__supervisor/assets/page.js`)).status).toBe(200);
  await owner.initialize();
  const compatibility = await (await fetch(`${origin}/__supervisor/api/status`)).json();
  expect(compatibility).not.toHaveProperty("slotsError");
  expect(compatibility.job).not.toHaveProperty("logTail");
  expect(compatibility).toMatchObject({ availableActions: ["rebuild"] });
  const status = supervisorStatusSchema.parse(await (await fetch(`${origin}/__supervisor/api/status?details=1`)).json());
  expect(status).toMatchObject({ applicationState: "stopped", recoveryRequired: false, availableActions: ["rebuild"], job: { phase: "failed", failureKind: "slots" }, slotsError: expect.any(String) });
  expect(await readFile(join(lifecycleRoot, "slots/current.json"), "utf8")).toBe('{"version":999}');
  const diagnostics = supervisorDiagnosticsSchema.parse(await (await fetch(`${origin}/__supervisor/api/diagnostics`)).json());
  expect(diagnostics).toMatchObject({ applicationPid: null, profileAvailable: true });
  const page = await fetch(`${origin}/__supervisor`);
  expect(page.status).toBe(200);
  expect(page.headers.get("content-security-policy")).toContain("script-src 'self'");
  expect((await fetch(origin)).status).toBe(503);
  expect((await fetch(`${origin}/__supervisor/assets/../private`)).status).toBe(404);
  expect((await fetch(`${origin}/__supervisor/api/prepare`, { method: "POST", headers: { Origin: "http://other.invalid", "Content-Type": "application/json" },
    body: JSON.stringify({ action: "rebuild", expectedGeneration: null }) })).status).toBe(403);
  const post = (route: string, value: object) => fetch(`${origin}/__supervisor/api/${route}`, {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(value),
  });
  const prepared = await post("prepare", { action: "rebuild", expectedGeneration: null });
  expect(prepared.status).toBe(200);
  const { confirmation } = await prepared.json();
  expect((await post("confirm", { confirmation, requestId: "scratch-recovery" })).status).toBe(200);
  await expect.poll(() => owner.inspect().job?.failureKind).toBe("checkout");
  const aside = (await readdir(lifecycleRoot)).find(name => name.startsWith("slots.recovery-"));
  expect(aside).toBeDefined();
  expect(await readFile(join(lifecycleRoot, aside!, "current.json"), "utf8")).toBe('{"version":999}');
  expect(owner.inspect()).toMatchObject({ slotsError: undefined, availableActions: ["rebuild"] });
});

it("keeps a malformed private status inspectable without starting or silently repairing the application", async () => {
  const root = await mkdtemp(join(tmpdir(), "promi-private-state-unit-"));
  roots.push(root);
  const lifecycleRoot = join(root, "lifecycle");
  await mkdir(lifecycleRoot, { mode: 0o700 });
  await writeFile(join(lifecycleRoot, "status.json"), '{"unknown":"private diagnostic"}', { mode: 0o600 });
  const owner = await createLifecycleSupervisor({ root: lifecycleRoot, profileRoot: root, repositoryRoot: resolve(import.meta.dirname, "../../../..") });
  cleanups.push(() => owner.close());
  await owner.initialize();
  expect(owner.inspect()).toMatchObject({ recoveryRequired: true, availableActions: ["rebuild"], applicationState: "stopped" });
  expect(owner.status().job?.error).toContain("could not be read");
  expect(owner.connection()).toBeUndefined();
  expect(JSON.stringify(owner.diagnostics())).not.toContain("private diagnostic");
  await owner.close();
  expect(await readFile(join(lifecycleRoot, "status.json"), "utf8")).toBe('{"unknown":"private diagnostic"}');
});

it("protects recovery APIs with the real password gate while permitting sign-in without a core", async () => {
  const root = await mkdtemp(join(tmpdir(), "promi-recovery-auth-unit-"));
  roots.push(root);
  const owner = await createLifecycleSupervisor({ root: join(root, "lifecycle"), profileRoot: root, repositoryRoot: resolve(import.meta.dirname, "../../../..") });
  cleanups.push(() => owner.close());
  const password = "scratch-recovery-passphrase";
  const gate = new PasswordGate(preparePasswordVerifier({ PROMI_PROFILE_HOME: root, PROMI_PASSWORD: password }));
  let origin = "http://127.0.0.1";
  const host = createProductionBrowser({ supervisor: owner, getConnection: () => undefined, rendererOutput: "/nonexistent",
    origin: () => origin, authorize: async () => true,
    passwordMiddleware: createBrowserPasswordMiddleware(gate, { secure: false, origin: () => origin }),
    passwordAuthorized: (request) => gate.authorized(sessionCookie(request, false, origin)), unsupportedReason: "" });
  cleanups.push(() => host.close());
  origin += `:${await host.listen({ host: "127.0.0.1", port: 0 })}`;
  expect((await fetch(`${origin}/__supervisor`)).status).toBe(200); // Public shell offers the password form.
  for (const route of ["status", "diagnostics"]) expect((await fetch(`${origin}/__supervisor/api/${route}`)).status).toBe(401);
  const login = await fetch(`${origin}/__promi/login`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ password }) });
  expect(login.status).toBe(204);
  const cookie = login.headers.get("set-cookie");
  if (!cookie) throw new Error("Password login did not set its session cookie");
  const status = await fetch(`${origin}/__supervisor/api/status`, { headers: { Cookie: cookie } });
  expect(status.status).toBe(200);
  expect(supervisorStatusSchema.parse(await status.json()).applicationState).toBe("stopped");
  expect((await fetch(`${origin}/__supervisor/api/diagnostics`, { headers: { Cookie: cookie } })).status).toBe(200);
  expect((await fetch(`${origin}/__supervisor/api/status`, { headers: { Cookie: cookie, Origin: "http://other.invalid" } })).status).toBe(403);
});

it("records fatal host failures privately without swallowing the crash or saving arbitrary diagnostics", async () => {
  const root = await mkdtemp(join(tmpdir(), "promi-host-crash-unit-"));
  roots.push(root);
  const lifecycleRoot = join(root, "lifecycle");
  const result = await new Promise<{ failed: boolean; stderr: string }>((done) => {
    execFile(process.execPath, [join(import.meta.dirname, "fixtures/lifecycle-host-crash.mjs"), lifecycleRoot, root, resolve(import.meta.dirname, "../../../..")], (error, _stdout, stderr) => done({ failed: error !== null, stderr }));
  });
  expect(result.failed).toBe(true);
  expect(result.stderr).toContain("Private diagnostics");
  const record = await readFile(join(lifecycleRoot, "last-host-failure.json"), "utf8");
  expect(JSON.parse(record)).toMatchObject({ code: "EPIPE", origin: "unhandledRejection", phase: null });
  expect(record).not.toContain("Private diagnostics");
});
