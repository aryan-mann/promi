import { execFile } from "node:child_process";
import { once } from "node:events";
import { request as httpRequest } from "node:http";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cp, realpath } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, it, vi } from "vitest";
import { ChatClient, ChatSession, createWebSocketTransportFactory, fetchCoreStateSection, reloadApp, respondToInteraction, updateMcpServerEnabled, updateModelProvider } from "@promi/client";
import { createAppPaths } from "@promi/config";
import { lifecyclePrepareResultSchema, supervisorStatusSchema, supervisorDiagnosticsSchema } from "@promi/protocol";
import { createProductionBrowser } from "../../../apps/desktop/scripts/lifecycle-browser.mjs";
import { createLifecycleSupervisor } from "../../../apps/desktop/scripts/lifecycle-supervisor.mjs";
import { assertProfileIdle } from "../../../apps/desktop/scripts/lifecycle-process.mjs";
import { createBrowserSharing } from "../../../apps/desktop/scripts/tailscale-sharing-host.mjs";
// Exercise the actual typed shared launcher authentication module.
import { PasswordGate, preparePasswordVerifier } from "../../../apps/desktop/scripts/password-auth.mjs";
import WebSocket from "ws";
import { acquireNativeLauncherProfile } from "../src/core/prompts/profile.js";
import { startLifecycleModel } from "./fixtures/lifecycle-model.js";

let root: string;
let profileLease: ReturnType<typeof acquireNativeLauncherProfile> | undefined;
let modelServer: Awaited<ReturnType<typeof startLifecycleModel>> | undefined;
const buildTimeout = 150_000; // Includes source capture, frozen installs, compilation and sealing.
let host: ReturnType<typeof createProductionBrowser> | undefined;
let client: ChatClient | undefined;
// A failed client or browser close must not skip supervisor shutdown or leave
// private dependency installations behind. If shutdown itself fails, keep the
// directory rather than removing files from under a possibly active scratch core.
const scratchOwners = new Set<Awaited<ReturnType<typeof createLifecycleSupervisor>>>();
const openScratchSupervisor: typeof createLifecycleSupervisor = async options => {
  const owner = await createLifecycleSupervisor(options);
  scratchOwners.add(owner);
  return owner;
};
afterEach(async () => {
  const failures: unknown[] = [];
  const attempt = async (cleanup: () => unknown) => {
    try { await cleanup(); return true; }
    catch (error) { failures.push(error); return false; }
  };
  const sockets = [attempt(() => client?.dispose()), attempt(() => host?.close())];
  await attempt(() => modelServer?.release());
  const stopped = await Promise.all([...scratchOwners].map(owner => attempt(() => owner.close())));
  await Promise.all(sockets);
  await attempt(() => modelServer?.close());
  await attempt(() => profileLease?.release());
  vi.unstubAllEnvs();
  if (root && stopped.every(Boolean)) await attempt(() => rmSync(root, { recursive: true, force: true }));
  if (failures.length) throw new AggregateError(failures, `Scratch lifecycle cleanup failed: ${root}`);
}, 120_000); // Private installations contain many files; shutdown and cleanup must finish.

it("recovers real build failures and stopped cores, installs isolated cached dependencies, and preserves chats and durable fences", async () => {
  root = await realpath(mkdtempSync(join(tmpdir(), "promi-supervisor-e2e-")));
  const home = join(root, "home");
  const profile = join(home, ".promi");
  const lifecycleRoot = join(root, "lifecycle");
  // Later rebuilds must keep using the same source even if another thread edits
  // the shared checkout while this workflow is building and draining cores.
  const frozenSource = join(root, "checkout");
  const generated = new Set([".git", "node_modules", "dist", "out", ".vite", ".cache", "coverage", "core-deploy"]);
  await cp(resolve(import.meta.dirname, "../../.."), frozenSource, { recursive: true, filter: path => {
    const name = basename(path);
    if (generated.has(name)) return false;
    const parent = dirname(path);
    return !(name.startsWith("pnpm-") && [join(".agents", "skills"), join(".claude", "skills")]
      .some(directory => parent.endsWith(sep + directory)) && lstatSync(path).isSymbolicLink());
  } });
  vi.stubEnv("HOME", home);
  vi.stubEnv("PROMI_PROFILE_HOME", undefined);
  vi.stubEnv("PROMI_PROFILE_DIRNAME", undefined);
  vi.stubEnv("PROMI_SHARED_AGENTS_DIR", join(root, "agents"));
  vi.stubEnv("PROMI_MAIN_CHAT_GREETING", "0");
  vi.stubEnv("PROMI_RUNTIME_REGISTRY_DIR", join(root, "registry"));
  vi.stubEnv("PI_OFFLINE", "1");
  const paths = createAppPaths();
  expect(paths.root).toBe(profile);
  profileLease = acquireNativeLauncherProfile(paths);
  const serverName = "machine-work__connections";
  const model = modelServer = await startLifecycleModel(serverName);
  const pluginRoot = join(home, ".well-known/promi/machine-work");
  mkdirSync(pluginRoot, { recursive: true });
  mkdirSync(paths.agentDir, { mode: 0o700 });
  writeFileSync(paths.modelsFile, JSON.stringify({ providers: { "promi-e2e": {
    api: "openai-completions", baseUrl: model.baseUrl, apiKey: "synthetic",
    models: [{ id: "scripted" }],
  } } }), { mode: 0o600 });
  writeFileSync(join(pluginRoot, "plugin.json"), JSON.stringify({
    $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: "machine-work",
  }));
  writeFileSync(join(pluginRoot, "mcp.json"), JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json", mcpServers: {
    connections: { type: "stdio", command: "node",
      args: [join(import.meta.dirname, "fixtures/reference-mcp-server.mjs")],
      env: { REFERENCE_MCP_CALLS: join(root, "mcp-calls.jsonl") } },
  } }));
  // A fresh launch must replace unusable saved builds even after an old host
  // persisted a recovery fence, without replacing the existing profile.
  mkdirSync(join(lifecycleRoot, "slots"), { recursive: true, mode: 0o700 });
  writeFileSync(join(lifecycleRoot, "slots/current.json"), "malformed saved build pointer");
  writeFileSync(join(lifecycleRoot, "recovery-required.json"), '{"recoveryRequired":true}');
  const owner = await openScratchSupervisor({ root: lifecycleRoot, profileRoot: profile, repositoryRoot: frozenSource });
  let origin = "http://127.0.0.1";
  const browser = createProductionBrowser({ supervisor: owner, getConnection: () => undefined, rendererOutput: "", origin: () => origin,
    authorize: async () => true, passwordMiddleware: (_request, _response, next) => next(), passwordAuthorized: () => true, unsupportedReason: "",
  });
  host = browser;
  origin += `:${await browser.listen({ host: "127.0.0.1", port: 0 })}`;
  expect((await fetch(`${origin}/__supervisor`)).status).toBe(200);
  expect(supervisorStatusSchema.parse(await (await fetch(`${origin}/__supervisor/api/status`)).json()).availableActions).toEqual(["rebuild"]);
  const startedAt = performance.now();
  await owner.initialize({ rebuild: true }); // Real capture, installation, Vite, probe and core.
  console.info(`[lifecycle-e2e] Source capture, compilation and startup: ${((performance.now() - startedAt) / 1000).toFixed(1)}s`);
  const initialJob = owner.inspect().job;
  const rebuildDiagnostic = [initialJob?.failureKind, initialJob?.summary, ...(initialJob?.logTail ?? []).slice(-12)].filter(Boolean).join("\n");
  expect(initialJob, rebuildDiagnostic || "The scratch rebuild did not report a failure reason").toMatchObject({ phase: "succeeded" });
  const connection = owner.connection();
  if (!connection) throw new Error("Supervisor did not activate its core");
  const generation = owner.active()?.id;
  expect(await (await fetch(origin)).text()).toContain(`content="${generation}"`);
  client = await ChatClient.connect({ serverId: connection.serverId, transport: createWebSocketTransportFactory(connection) });
  await updateModelProvider(connection, "promi-e2e", { enabled: true });
  const chat = await ChatSession.create(client, { cwd: paths.workspaceDir, model: { provider: "promi-e2e", id: "scripted" } });
  const id = chat.id;
  // The profile supplies only policy. The adapter must obtain the actual transport
  // from this machine plugin inside the compiled, sealed supervisor slot.
  writeFileSync(paths.mcpFile, JSON.stringify({ mcpServers: { [serverName]: { lifecycle: "keep-alive" } },
    settings: { agentPluginPaths: [pluginRoot] } }), { mode: 0o600 });
  // Reload never prompts; turning the server on in Settings approves and connects it.
  await reloadApp(connection);
  await updateMcpServerEnabled(connection, serverName, true);
  const settings = await fetchCoreStateSection(connection, "settings");
  expect(settings.section === "settings" && settings.state.connections).toContainEqual(expect.objectContaining({ name: serverName, status: "connected" }));
  await chat.submit("MCP ECHO E2E");
  await expect.poll(() => chat.state.transcript.findLast(item => item.role === "tool"), { timeout: 15_000 })
    .toMatchObject({ isError: false, content: expect.arrayContaining([expect.objectContaining({ text: expect.stringContaining("REFERENCE_ECHO:supervised") })]) });
  expect(JSON.parse(readFileSync(join(root, "mcp-calls.jsonl"), "utf8"))).toEqual({ tool: "echo", text: "supervised" });
  await chat.dispose();
  await client.dispose();
  client = undefined;

  // Sharing is a second authenticated front door, not a new core or a maintenance pause.
  // Keep a genuinely admitted model turn blocked while Serve is enabled and disabled.
  // Promi owns regular-chat cwd: the protocol's caller-supplied cwd does not
  // relocate a product chat away from this shared workspace.
  const sharingWork = paths.workspaceDir;
  expect(model.active()).toBe(0);
  const localClient = await ChatClient.connect({ serverId: connection.serverId, transport: createWebSocketTransportFactory(connection) });
  const heldWork = await ChatSession.create(localClient, { cwd: sharingWork, model: { provider: "promi-e2e", id: "scripted" } });
  const sharingPassword = "synthetic-sharing-password";
  const gate = new PasswordGate(preparePasswordVerifier({ PROMI_PROFILE_HOME: profile, PROMI_PASSWORD: sharingPassword }));
  const sharingOrigin = "https://sharing.example.ts.net";
  let serveTarget: string | undefined;
  const sharing = await createBrowserSharing({ profileRoot: profile, supervisor: owner, rendererOutput: "", passwordGate: gate,
    run: async (args) => {
      if (args[0] === "status") return JSON.stringify({ BackendState: "Running", Self: { DNSName: "sharing.example.ts.net.", UserID: 7 }, User: { "7": { LoginName: "owner@example.com" } }, CertDomains: ["sharing.example.ts.net"] });
      if (args[1] === "status") return JSON.stringify(serveTarget ? { TCP: { "443": { HTTPS: true } }, Web: { "sharing.example.ts.net:443": { Handlers: { "/": { Proxy: serveTarget } } } } } : {});
      serveTarget = args.at(-1) === "off" ? undefined : args.at(-1);
      return "";
    },
  });
  let remoteSocket: WebSocket | undefined;
  try {
    await heldWork.submit("LIFECYCLE_HOLD parent");
    await expect.poll(model.active, { timeout: 15_000 }).toBe(1);
    const pidBeforeSharing = owner.diagnostics().applicationPid;
    const enabled = await sharing.update({ revision: (await sharing.status()).revision, enabled: true, allowedLogin: "" });
    expect(enabled.state).toBe("on");
    if (!serveTarget) throw new Error("Synthetic Serve route missing");
    const backend = new URL(serveTarget);
    const login = await new Promise<string>((done, fail) => {
      const request = httpRequest({ hostname: backend.hostname, port: backend.port, path: "/__promi/login", method: "POST", headers: {
        Host: new URL(sharingOrigin).host, Origin: sharingOrigin, "Content-Type": "application/json", "Tailscale-User-Login": "owner@example.com",
      } }, (response) => {
        response.resume(); response.on("end", () => {
          const cookie = response.headers["set-cookie"]?.[0]?.split(";")[0];
          if (response.statusCode !== 204 || !cookie) fail(new Error("Synthetic remote login rejected")); else done(cookie);
        });
      });
      request.once("error", fail); request.end(JSON.stringify({ password: sharingPassword }));
    });
    remoteSocket = new WebSocket(`ws://${backend.host}/pi?token=${connection.token}&promiGeneration=${generation}`, {
      origin: sharingOrigin, headers: { Host: new URL(sharingOrigin).host, Cookie: login, "Tailscale-User-Login": "owner@example.com" },
    });
    await once(remoteSocket, "open");
    const remoteDisconnected = once(remoteSocket, "close");
    expect((await fetch(`${origin}/health?token=${connection.token}`)).status).toBe(200);
    expect((await sharing.update({ revision: enabled.revision, enabled: false, allowedLogin: enabled.allowedLogin })).state).toBe("off");
    await remoteDisconnected;
    expect(serveTarget).toBeUndefined();
    expect(owner.diagnostics().applicationPid).toBe(pidBeforeSharing);
    expect(owner.active()?.id).toBe(generation);
    expect(model.active()).toBe(1);
    expect(JSON.stringify(heldWork.state.transcript)).not.toContain("Replicated response.");
    expect((await fetch(`${origin}/health?token=${connection.token}`)).status).toBe(200);
    model.release();
    await expect.poll(() => heldWork.phase === "idle" && JSON.stringify(heldWork.state.transcript).includes("Replicated response."), { timeout: 15_000 }).toBe(true);
    expect(heldWork.state.transcript.filter((item) => item.role === "user" && JSON.stringify(item).includes("LIFECYCLE_HOLD parent"))).toHaveLength(1);
  } finally {
    model.release();
    remoteSocket?.terminate();
    await sharing.close();
    try {
      await expect.poll(() => heldWork.phase === "idle", { timeout: 15_000 }).toBe(true);
    } finally {
      await heldWork.dispose();
      await localClient.dispose();
    }
  }

  client = await ChatClient.connect({ serverId: connection.serverId, transport: createWebSocketTransportFactory(connection) });
  const finishing = await ChatSession.create(client, { model: { provider: "promi-e2e", id: "scripted" } });
  await finishing.submit("LIFECYCLE_HOLD parent for graceful restart");
  await expect.poll(model.active, { timeout: 15_000 }).toBe(1);
  const socket = new WebSocket(`${origin.replace("http", "ws")}/pi?token=${connection.token}&promiGeneration=${generation}`, { origin });
  await once(socket, "open");
  const disconnected = once(socket, "close");
  const post = (path: string, input: unknown) => fetch(`${origin}/__supervisor/api/${path}`, {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(input),
  });
  const prepareResponse = await post("prepare", { action: "restart", expectedGeneration: generation });
  expect(prepareResponse.status).toBe(200);
  const prepared = lifecyclePrepareResultSchema.parse(await prepareResponse.json());
  const confirmResponse = await post("confirm", { confirmation: prepared.confirmation, requestId: "restart-1" });
  expect(confirmResponse.status).toBe(200);
  await expect.poll(() => owner.status().job?.logs.some(line => line.startsWith("Waiting for") && line.includes("to finish")), { timeout: 15_000 }).toBe(true);
  expect(model.active()).toBe(1);
  model.release();
  await disconnected;
  await finishing.dispose();
  await client.dispose();
  client = undefined;
  for (let attempt = 0; attempt < 20; attempt++) {
    await new Promise<void>((done, fail) => {
      const socket = createConnection({ host: "127.0.0.1", port: Number(new URL(origin).port) }, () => {
        socket.write(`GET /pi?promiGeneration=${generation} HTTP/1.1\r\nHost: ${new URL(origin).host}\r\nOrigin: ${origin}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`);
        setImmediate(() => socket.resetAndDestroy());
      });
      socket.once("error", fail);
      socket.once("close", () => setImmediate(done));
    });
  }
  await expect.poll(() => owner.status().job?.phase, { timeout: 30_000 }).toBe("succeeded");
  const next = owner.connection();
  if (!next) throw new Error("Supervisor did not activate its replacement");
  expect(next.serverId).not.toBe(connection.serverId);
  expect(owner.active()?.id).toBe(generation);
  client = await ChatClient.connect({ serverId: next.serverId, transport: createWebSocketTransportFactory(next) });
  expect((await client.listSessions()).filter((session) => session.id === id)).toHaveLength(1);
  const finished = await ChatSession.open(client, finishing.id);
  expect(finished.state.transcript.findLast(item => item.role === "assistant")).toMatchObject({
    status: "complete", content: expect.arrayContaining([expect.objectContaining({ text: "Replicated response." })]),
  });
  await finished.dispose();
  expect(() => assertProfileIdle(profile)).toThrow("The profile is in use");

  await client.dispose();
  client = undefined;
  const applicationPid = owner.diagnostics().applicationPid;
  if (!applicationPid) throw new Error("Missing scratch application PID");
  process.kill(applicationPid, "SIGTERM"); // Only this test's verified scratch child; simulate an ordinary core exit.
  await expect.poll(() => owner.inspect().applicationState, { timeout: 15_000 }).toBe("stopped");
  const stopped = supervisorStatusSchema.parse(await (await fetch(`${origin}/__supervisor/api/status`)).json());
  expect(stopped.availableActions).toContain("rebuild");
  expect((await fetch(`${origin}/__supervisor`)).status).toBe(200);
  expect((await fetch(`${origin}/__promi/connection`)).status).toBe(503);
  expect(supervisorDiagnosticsSchema.parse(await (await fetch(`${origin}/__supervisor/api/diagnostics`)).json()).lastExit?.pid).toBe(applicationPid);
  const recovery = lifecyclePrepareResultSchema.parse(await (await post("prepare", { action: "rebuild", expectedGeneration: generation })).json());
  expect((await post("confirm", { confirmation: recovery.confirmation, requestId: "recover-stopped" })).status).toBe(200);
  await expect.poll(() => owner.status().job?.phase, { timeout: buildTimeout }).toBe("succeeded");
  const recovered = owner.connection();
  if (!recovered) throw new Error("Supervisor did not rebuild the stopped application");
  expect(owner.active()?.id).not.toBe(generation);
  client = await ChatClient.connect({ serverId: recovered.serverId, transport: createWebSocketTransportFactory(recovered) });
  expect((await client.listSessions()).filter((session) => session.id === id)).toHaveLength(1);

  // Only captured source goes into this scratch checkout. Every build must
  // acquire its own dependencies without the user's node_modules or live source.
  const activeGeneration = owner.active();
  if (!activeGeneration) throw new Error("Missing recovered generation");
  const snapshotRoot = resolve(dirname(activeGeneration.coreEntry), "../../..");
  const checkout = join(root, "broken-checkout");
  await cp(snapshotRoot, checkout, { recursive: true,
    filter: (path) => !["node_modules", "dist", "out"].includes(basename(path)) });
  const buildConfig = join(checkout, "packages/core/vite.config.ts");
  const originalConfig = readFileSync(buildConfig);
  writeFileSync(buildConfig, "this is a broken build configuration!");
  const emptyOwner = await openScratchSupervisor({ root: join(root, "first-build-lifecycle"), profileRoot: join(root, "first-build-profile"), repositoryRoot: checkout });
  let recoveryOrigin = "http://127.0.0.1";
  const recoveryHost = createProductionBrowser({ supervisor: emptyOwner, getConnection: () => undefined, rendererOutput: "",
    origin: () => recoveryOrigin, authorize: async () => true, passwordMiddleware: (_request, _response, next) => next(), passwordAuthorized: () => true, unsupportedReason: "" });
  try {
    recoveryOrigin += `:${await recoveryHost.listen({ host: "127.0.0.1", port: 0 })}`;
    await emptyOwner.initialize(); // Actual Vite fails before any production-profile core starts.
    expect(emptyOwner.inspect()).toMatchObject({ generation: null, recoveryRequired: false, availableActions: ["rebuild"], job: { phase: "failed" } });
    expect((await fetch(`${recoveryOrigin}/__supervisor`)).status).toBe(200);
    writeFileSync(buildConfig, originalConfig);
    const prepareResponse = await fetch(`${recoveryOrigin}/__supervisor/api/prepare`, { method: "POST", headers: { Origin: recoveryOrigin, "Content-Type": "application/json" }, body: JSON.stringify({ action: "rebuild", expectedGeneration: null }) });
    expect(prepareResponse.status).toBe(200);
    const prepared = lifecyclePrepareResultSchema.parse(await prepareResponse.json());
    expect((await fetch(`${recoveryOrigin}/__supervisor/api/confirm`, { method: "POST", headers: { Origin: recoveryOrigin, "Content-Type": "application/json" }, body: JSON.stringify({ confirmation: prepared.confirmation, requestId: "first-build-retry" }) })).status).toBe(200);
    await expect.poll(() => emptyOwner.inspect().applicationState, { timeout: buildTimeout }).toBe("running");
    expect(emptyOwner.status().generation).not.toBeNull();
    expect((await fetch(`${recoveryOrigin}/`)).status).toBe(200);

    const recoveryPost = (path: string, input: unknown) => fetch(`${recoveryOrigin}/__supervisor/api/${path}`, {
      method: "POST", headers: { Origin: recoveryOrigin, "Content-Type": "application/json" }, body: JSON.stringify(input),
    });
    const rebuild = async (requestId: string) => {
      await expect.poll(() => emptyOwner.inspect().availableActions, { timeout: 15_000 }).toContain("rebuild");
      const response = await recoveryPost("prepare", { action: "rebuild", expectedGeneration: emptyOwner.status().generation });
      expect(response.status).toBe(200);
      const prepared = lifecyclePrepareResultSchema.parse(await response.json());
      expect((await recoveryPost("confirm", { confirmation: prepared.confirmation, requestId })).status).toBe(200);
    };
    // Populate both real compiled slots before changing only the scratch checkout.
    await rebuild("retain-rollback");
    await expect.poll(() => emptyOwner.status().job?.phase, { timeout: buildTimeout }).toBe("succeeded");
    expect(emptyOwner.status().rollbackAvailable).toBe(true);
    const retained = emptyOwner.active();
    const retainedConnection = emptyOwner.connection();
    const retainedPid = emptyOwner.diagnostics().applicationPid;
    if (!retainedConnection || !retained) throw new Error("Missing scratch core connection");
    const manifestPath = join(checkout, "packages/core/package.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.dependencies.picocolors = "1.1.1"; // Existing transitive package, newly required directly.
    writeFileSync(manifestPath, JSON.stringify(manifest));
    for (const requestId of ["reject-stale-lockfile", "reject-stale-lockfile-again"]) {
      await rebuild(requestId);
      await expect.poll(() => emptyOwner.status().job?.phase, { timeout: 30_000 }).toBe("failed");
      const status = supervisorStatusSchema.parse(await (await fetch(`${recoveryOrigin}/__supervisor/api/status`)).json());
      expect(status.job?.error).toContain("Dependencies could not be installed from the lockfile");
      expect(status).toMatchObject({ applicationState: "running", recoveryRequired: false, generation: retained.id });
      expect(emptyOwner.active()).toEqual(retained);
      expect(emptyOwner.diagnostics().applicationPid).toBe(retainedPid);
      expect(emptyOwner.connection()?.serverId).toBe(retainedConnection.serverId);
      expect((await fetch(`${recoveryOrigin}/health`, { headers: { Authorization: `Bearer ${retainedConnection.token}` } })).status).toBe(200);
    }

    // Preparing the lockfile does not install anything in this source-only checkout.
    await promisify(execFile)("pnpm", ["install", "--lockfile-only", "--ignore-scripts"], { cwd: checkout });
    const coreSource = join(checkout, "packages/core/src/core/lifecycle/serve.ts");
    writeFileSync(coreSource, `import colors from "picocolors";
if (typeof colors.green !== "function") throw new Error("New dependency did not load");
${readFileSync(coreSource, "utf8")}`);
    await rebuild("apply-new-dependency");
    await expect.poll(() => emptyOwner.status().job?.phase, { timeout: buildTimeout }).toBe("installing");
    expect(emptyOwner.diagnostics().applicationPid).toBe(retainedPid);
    expect((await fetch(`${recoveryOrigin}/health`, { headers: { Authorization: `Bearer ${retainedConnection.token}` } })).status).toBe(200);
    await expect.poll(() => emptyOwner.status().job?.phase, { timeout: buildTimeout }).toBe("succeeded");
    const updated = emptyOwner.active();
    if (!updated) throw new Error("Missing updated scratch generation");
    expect(updated.dependenciesFingerprintVersion).toBe(5);
    expect(updated.dependenciesFingerprint).not.toBe(retained.dependenciesFingerprint);
    expect(emptyOwner.status().rollbackAvailable).toBe(false); // Package isolation is not data rollback permission.
    const updatedRoot = resolve(dirname(updated.coreEntry), "../../..");
    const dependencyFile = await realpath(join(updatedRoot, "packages/core/node_modules/picocolors/picocolors.js"));
    expect(dependencyFile.startsWith(`${updatedRoot}${sep}packages${sep}core${sep}node_modules${sep}.pnpm${sep}`)).toBe(true);
    expect(JSON.parse(readFileSync(join(dirname(dependencyFile), "package.json"), "utf8")).version).toBe("1.1.1");

    // A second independent installation succeeds entirely from the shared cache.
    vi.stubEnv("pnpm_config_offline", "true");
    await rebuild("reuse-cached-dependencies-offline");
    await expect.poll(() => emptyOwner.status().job?.phase, { timeout: buildTimeout }).toBe("succeeded");
    const cached = emptyOwner.active();
    if (!cached) throw new Error("Missing cache-backed scratch generation");
    const cachedRoot = resolve(dirname(cached.coreEntry), "../../..");
    const cachedDependency = await realpath(join(cachedRoot, "packages/core/node_modules/picocolors/picocolors.js"));
    expect(cachedDependency.startsWith(`${cachedRoot}${sep}packages${sep}core${sep}node_modules${sep}.pnpm${sep}`)).toBe(true);
    expect(cachedDependency).not.toBe(dependencyFile);
    const currentBytes = readFileSync(cachedDependency, "utf8");
    writeFileSync(dependencyFile, "throw new Error('standby package edit');");
    expect(readFileSync(cachedDependency, "utf8")).toBe(currentBytes);
    const cachedConnection = emptyOwner.connection();
    if (!cachedConnection) throw new Error("Missing cache-backed core connection");
    expect((await fetch(`${recoveryOrigin}/health`, { headers: { Authorization: `Bearer ${cachedConnection.token}` } })).status).toBe(200);

    // Cancel an actual running package-manager lifecycle script, then verify that
    // neither it nor the application was left in an uncertain replacement state.
    const rootManifestPath = join(checkout, "package.json");
    const originalRootManifest = readFileSync(rootManifestPath, "utf8");
    const rootManifest = JSON.parse(originalRootManifest);
    rootManifest.packageManager = "pnpm@0.0.0";
    writeFileSync(rootManifestPath, JSON.stringify(rootManifest));
    try {
      await rebuild("refuse-package-manager-upgrade");
      await expect.poll(() => emptyOwner.status().job?.phase, { timeout: 30_000 }).toBe("failed");
      expect(emptyOwner.status().job?.error).toContain("Dependencies could not be installed");
      expect(emptyOwner.connection()?.serverId).toBe(cachedConnection.serverId);
      expect(emptyOwner.inspect().recoveryRequired).toBe(false);
    } finally { writeFileSync(rootManifestPath, originalRootManifest); }
    rootManifest.packageManager = JSON.parse(originalRootManifest).packageManager;
    const installPidPath = join(root, "install-script.pid");
    const installScript = join(checkout, "install-wait.mjs");
    rootManifest.scripts.postinstall = "node install-wait.mjs";
    writeFileSync(rootManifestPath, JSON.stringify(rootManifest));
    writeFileSync(installScript, `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(installPidPath)}, String(process.pid));\nsetInterval(() => {}, 1000);\n`);
    try {
      await rebuild("cancel-dependency-install");
      await expect.poll(() => {
        try { return Number(readFileSync(installPidPath, "utf8")); } catch { return 0; }
      }, { timeout: buildTimeout }).toBeGreaterThan(0);
      const installerPid = Number(readFileSync(installPidPath, "utf8"));
      expect(emptyOwner.status().job?.phase).toBe("installing");
      const job = emptyOwner.status().job;
      if (!job) throw new Error("Missing installation job");
      expect((await recoveryPost("cancel", { jobId: job.id })).status).toBe(200);
      await expect.poll(() => emptyOwner.status().job?.phase, { timeout: 15_000 }).toBe("cancelled");
      await expect.poll(() => {
        try { process.kill(installerPid, 0); return true; } catch { return false; }
      }, { timeout: 15_000 }).toBe(false);
      expect(emptyOwner.connection()?.serverId).toBe(cachedConnection.serverId);
      expect(emptyOwner.inspect().recoveryRequired).toBe(false);
      expect((await fetch(`${recoveryOrigin}/health`, { headers: { Authorization: `Bearer ${cachedConnection.token}` } })).status).toBe(200);
    } finally {
      writeFileSync(rootManifestPath, originalRootManifest);
      rmSync(installScript, { force: true });
    }
  } finally { await recoveryHost.close(); await emptyOwner.close(); }

  const cancelledOwner = await openScratchSupervisor({ root: join(root, "first-build-lifecycle"), profileRoot: join(root, "first-build-profile"), repositoryRoot: checkout });
  const cancelHost = createProductionBrowser({ supervisor: cancelledOwner, getConnection: () => undefined, rendererOutput: "",
    origin: () => "http://127.0.0.1", authorize: async () => true, passwordMiddleware: (_request, _response, next) => next(), passwordAuthorized: () => true, unsupportedReason: "" });
  try {
    await cancelHost.listen({ host: "127.0.0.1", port: 0 });
    const initializing = cancelledOwner.initialize();
    const job = cancelledOwner.status().job;
    if (!job) throw new Error("Missing startup job");
    cancelledOwner.cancel({ jobId: job.id });
    await initializing;
    expect(cancelledOwner.status().job?.phase).toBe("cancelled");
    expect(cancelledOwner.connection()).toBeUndefined();
    expect(cancelledOwner.diagnostics().applicationPid).toBeNull();
  } finally { await cancelHost.close(); await cancelledOwner.close(); }

  // Stop work now must replace the core even while the provider is holding a turn.
  const stuck = await ChatSession.create(client, { cwd: paths.workspaceDir, model: { provider: "promi-e2e", id: "scripted" } });
  await stuck.submit("LIFECYCLE_HOLD parent");
  await expect.poll(model.active, { timeout: 15_000 }).toBe(1);
  const stuckServerId = owner.connection()?.serverId;
  const stopWork = lifecyclePrepareResultSchema.parse(await (await post("prepare", { action: "restart", expectedGeneration: owner.status().generation })).json());
  expect((await post("confirm", { confirmation: stopWork.confirmation, requestId: "stop-work" })).status).toBe(200);
  await expect.poll(() => owner.status().job?.logs.some((line) => line.startsWith("Waiting for") && line.includes("to finish")), { timeout: 15_000 }).toBe(true);
  const stopJob = owner.status().job;
  if (!stopJob) throw new Error("Missing draining restart");
  expect((await post("interrupt", { jobId: stopJob.id })).status).toBe(200);
  await expect.poll(() => owner.status().job?.phase, { timeout: buildTimeout }).toBe("succeeded");
  expect(owner.status().job?.logs).toContain("Stopping active work now, as requested.");
  expect(owner.inspect().recoveryRequired).toBe(false);
  await stuck.dispose();
  await client.dispose();
  const afterStop = owner.connection();
  if (!afterStop) throw new Error("Supervisor did not restart after stopping work");
  expect(afterStop.serverId).not.toBe(stuckServerId);
  client = await ChatClient.connect({ serverId: afterStop.serverId, transport: createWebSocketTransportFactory(afterStop) });
  expect((await client.listSessions()).filter((session) => session.id === stuck.id)).toHaveLength(1);
  await expect.poll(model.active).toBe(0);

  // Ctrl-C reaches the launcher and its core together while a Restart waits for active work.
  // The drain pause dies with the core, so stopping the launcher must not fence the profile.
  const held = await ChatSession.create(client, { cwd: paths.workspaceDir, model: { provider: "promi-e2e", id: "scripted" } });
  await held.submit("LIFECYCLE_HOLD parent");
  await expect.poll(model.active, { timeout: 15_000 }).toBe(1);
  const waiting = owner.prepare({ action: "restart", expectedGeneration: owner.status().generation });
  owner.confirm({ confirmation: waiting.confirmation, requestId: "interrupted-drain" });
  await expect.poll(() => owner.status().job?.logs.some((line) => line.startsWith("Waiting for")), { timeout: 15_000 }).toBe(true);
  await held.dispose();
  await client.dispose();
  client = undefined;
  const interruptedPid = owner.diagnostics().applicationPid;
  if (!interruptedPid) throw new Error("Missing scratch application PID");
  process.kill(interruptedPid, "SIGINT"); // Only this test's verified scratch child.
  const closing = owner.close();
  model.release();
  await closing;
  expect(owner.status().job?.phase).toBe("cancelled");
  expect(existsSync(join(lifecycleRoot, "recovery-required.json"))).toBe(false);
  const relaunched = await openScratchSupervisor({ root: lifecycleRoot, profileRoot: profile, repositoryRoot: frozenSource });
  await relaunched.initialize();
  expect(relaunched.status().job?.phase).toBe("succeeded");
  const resumed = relaunched.connection();
  if (!resumed) throw new Error("Supervisor did not relaunch after an interrupted drain");
  client = await ChatClient.connect({ serverId: resumed.serverId, transport: createWebSocketTransportFactory(resumed) });
  expect((await client.listSessions()).filter((session) => session.id === id)).toHaveLength(1);

  const retry = relaunched.prepare({ action: "restart", expectedGeneration: relaunched.status().generation });
  const statusFile = join(lifecycleRoot, "status.json");
  const status = readFileSync(statusFile);
  rmSync(statusFile);
  mkdirSync(statusFile); // Real filesystem failure, not an injected persistence mock.
  try {
    const input = { confirmation: retry.confirmation, requestId: "failed-ack" };
    expect(() => relaunched.confirm(input)).toThrow();
    expect(() => relaunched.confirm(input)).toThrow("Application lifecycle state changed");
    expect(relaunched.inspect()).toMatchObject({ recoveryRequired: true, availableActions: ["rebuild"] });
    expect(relaunched.connection()?.serverId).toBe(resumed.serverId);
    expect((await fetch(`${resumed.httpOrigin}/health`, { headers: { Authorization: `Bearer ${resumed.token}` } })).status).toBe(200);
    expect(JSON.parse(readFileSync(join(lifecycleRoot, "recovery-required.json"), "utf8"))).toEqual({ recoveryRequired: true });
  } finally {
    rmSync(statusFile, { recursive: true });
    writeFileSync(statusFile, status, { mode: 0o600 });
  }
  await client.dispose();
  client = undefined;
  await relaunched.close();
  expect(relaunched.diagnostics().applicationPid).toBeNull();
  expect(existsSync(join(lifecycleRoot, "recovery-required.json"))).toBe(true);
}, 900_000);
