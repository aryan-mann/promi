import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, renameSync, rmSync, lstatSync, fstatSync, readdirSync, openSync, closeSync, constants } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { PROMI_RUNTIME_REGISTRY_DIR_ENV, runtimeRegistryDirectory } from "./runtime-manifest.mjs";
import { passwordProfileRoot } from "./password-auth.mjs";

const readinessSchema = z.object({
  type: z.literal("promi-core-ready"), httpOrigin: z.string().url(), webSocketUrl: z.string().url(),
  serverId: z.string().min(1).max(256), token: z.string().min(32).max(1024),
}).strict();
const drainSchema = z.object({
  gracefulInterrupt: z.literal(true).optional(),
  paused: z.boolean(), active: z.number().int().nonnegative().safe(),
  blockers: z.array(z.object({
    label: z.string().min(1).max(128), active: z.number().int().positive().safe(), oldestMs: z.number().nonnegative().safe(),
  }).strict()).max(64).optional(),
}).strict();

export function processAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return true; // Invalid ownership is not permission to start.
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== "ESRCH"; }
}
function readOwner(directory) {
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Invalid lifecycle lock directory");
  const file = join(directory, "owner.json");
  const info = lstatSync(file);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 4096) throw new Error("Invalid lifecycle lock owner");
  const owner = JSON.parse(readFileSync(file, "utf8"));
  if (owner.version !== 1 || !Number.isSafeInteger(owner.pid) || owner.pid < 1 || typeof owner.token !== "string" || !/^[a-zA-Z0-9-]{1,128}$/.test(owner.token)) throw new Error("Unverifiable profile lock");
  return owner;
}
function profileOwner(profileRoot) {
  const directory = join(profileRoot, "core.lock");
  try { lstatSync(directory); }
  catch (error) { return error.code === "ENOENT" ? null : { pid: null }; }
  try {
    const { pid } = readOwner(directory);
    // Signal 0 is a liveness query. Reclamation still belongs to the core.
    return processAlive(pid) ? { pid } : null;
  } catch { return { pid: null }; }
}

function manifestIdentity(directory, pid) {
  let files;
  try {
    if (!lstatSync(directory).isDirectory()) return;
    files = readdirSync(directory).filter(name => /^[a-f0-9]{64}\.json$/.test(name)).slice(0, 256);
  } catch { return; }
  for (const name of files) {
    try {
      const fd = openSync(join(directory, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      let value;
      try {
        const info = fstatSync(fd);
        if (!info.isFile() || info.size > 16_384) continue;
        value = JSON.parse(readFileSync(fd, "utf8"));
      } finally { closeSync(fd); }
      if (value.schemaVersion !== 1 || name !== `${value.instanceId}.json` || value.state !== "running" && value.state !== "starting" ||
          value.process?.pid !== pid && value.lifecycle?.applicationPid !== pid) continue;
      const { mode, surface } = value.identity ?? {};
      if ((mode === "development" || mode === "production") && (surface === "web" || surface === "electron")) return { instanceId: value.instanceId, mode, surface };
    } catch { /* A registry entry is diagnostic only. */ }
  }
}

export function inspectProfileOwner(profileRoot) {
  const owner = profileOwner(profileRoot);
  if (!owner?.pid) return owner;
  const locations = new Set([join(profileRoot, "runtime", "instances")]);
  if (process.env[PROMI_RUNTIME_REGISTRY_DIR_ENV]?.trim()) locations.add(runtimeRegistryDirectory());
  for (const directory of locations) {
    const runtime = manifestIdentity(directory, owner.pid);
    if (runtime) return { ...owner, runtime };
  }
  return owner;
}

export class ProfileBusyError extends Error {
  constructor(pid) {
    super(pid ? `The profile is in use by process ${pid}. Stop that Promi process, then try again.`
      : "The profile lock could not be verified. Check that Promi is stopped before inspecting the lock, then try again.");
    this.name = "ProfileBusyError";
  }
}
export function assertProfileIdle(profileRoot) {
  const owner = profileOwner(profileRoot);
  if (owner) throw new ProfileBusyError(owner.pid);
}
export function claimSupervisor(directory) {
  const token = randomUUID();
  try { mkdirSync(directory, { mode: 0o700 }); }
  catch (error) {
    if (error.code !== "EEXIST") throw error;
    let owner;
    try { owner = readOwner(directory); }
    catch (error) { throw new Error(`${error.message}: ${directory}. It is safe to delete when Promi is stopped.`); }
    if (processAlive(owner.pid)) {
      throw new Error(`A lifecycle supervisor already owns this profile (process ${owner.pid}). Stop it first, for example with \`kill ${owner.pid}\`.`);
    }
    // Never signal a persisted PID. A stale owner may only be reclaimed, not killed.
    // A simultaneous reclaimer must fail rather than replacing its newly acquired lock.
    const stale = `${directory}.stale`;
    try { mkdirSync(stale, { mode: 0o700 }); }
    catch { throw new Error(`Lifecycle lock recovery already in progress: ${stale}. It is safe to delete when Promi is stopped.`); }
    try {
      if (readOwner(directory).token !== owner.token) throw new Error("Lifecycle lock changed during recovery");
      rmSync(directory, { recursive: true });
      mkdirSync(directory, { mode: 0o700 });
    } finally { rmSync(stale, { recursive: true }); }
  }
  writeFileSync(join(directory, "owner.json"), JSON.stringify({ version: 1, pid: process.pid, token }), { mode: 0o600, flag: "wx" });
  return { release() {
    if (readOwner(directory).token !== token) throw new Error("Lifecycle ownership changed");
    const retired = `${directory}.release-${token}`;
    renameSync(directory, retired);
    rmSync(retired, { recursive: true });
  } };
}

export function validateCoreConnection(value) {
  value = readinessSchema.parse(value);
  const http = new URL(value.httpOrigin);
  const ws = new URL(value.webSocketUrl);
  if (http.protocol !== "http:" || http.hostname !== "127.0.0.1" || http.username || http.password || ws.protocol !== "ws:" || ws.hostname !== "127.0.0.1" || ws.port !== http.port || ws.username || ws.password || !http.port || http.pathname !== "/" || http.search || http.hash || ws.pathname !== "/pi" || ws.search || ws.hash) throw new Error("Core must listen on loopback");
  return { httpOrigin: http.origin, webSocketUrl: ws.toString(), serverId: value.serverId, token: value.token };
}

// Both browser launch paths consume the same bounded stdout protocol. Never
// forward raw lines or parser errors: even malformed output can carry a bearer.
export function createCoreReadinessReader() {
  let buffered = "";
  return (chunk) => {
    buffered += chunk;
    if (buffered.length > 16_384) throw new Error("Oversized readiness envelope");
    const lines = buffered.split("\n");
    buffered = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      let envelope;
      try { envelope = JSON.parse(line); } catch { continue; }
      // SDK initialization may emit unrelated diagnostics before readiness.
      if (envelope?.type !== "promi-core-ready") continue;
      try { return validateCoreConnection(envelope); }
      catch { throw new Error("Invalid readiness envelope"); }
    }
  };
}

/** Preserve normal profile discovery; an explicit profile override also isolates machine plugins. */
export function coreProfileEnvironment(profileRoot, isolatedProfile = false, env = process.env) {
  if (!profileRoot) return {};
  // Do not manufacture PROMI_PROFILE_HOME when the inherited launch environment
  // already selects this profile. That flag deliberately changes home/discovery
  // semantics, not just the database location. Probes must still force isolation.
  const override = isolatedProfile || profileRoot !== passwordProfileRoot(env);
  return {
    ...(override ? { PROMI_PROFILE_HOME: profileRoot } : {}),
    ...(isolatedProfile ? { PROMI_SHARED_AGENTS_DIR: join(profileRoot, "agents"), PROMI_MAIN_CHAT_GREETING: "0" } : {}),
  };
}

/** Child ownership never depends on PID lookup: only this exact ChildProcess can be stopped. */
export function launchCore(entry, cwd, { key, lifecycleUrl, profileRoot, isolatedProfile = false, cacheDirectory, onExit = () => {}, onLog = () => {}, onCredential = () => {} }) {
  const child = spawn(process.execPath, [entry], {
    cwd,
    env: {
      ...process.env,
      ...(cacheDirectory ? { JITI_FS_CACHE: cacheDirectory } : {}),
      ...coreProfileEnvironment(profileRoot, isolatedProfile),
      PROMI_OPERATING_ENVIRONMENT: "web", PROMI_LIFECYCLE_KEY: key, PROMI_LIFECYCLE_URL: lifecycleUrl, PROMI_LIFECYCLE_START_PAUSED: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let connection;
  let exited = false;
  let stopRequested = false;
  let readySettled = false;
  let resolveExit;
  const exit = new Promise((resolve) => { resolveExit = resolve; });
  let forceTimer;
  const stop = ({ forceAfterMs } = {}) => {
    // Cancellation and cleanup can overlap. Send one signal and share the exit wait.
    if (!exited && !stopRequested) { stopRequested = true; child.kill("SIGTERM"); }
    // Only a person who chose to stop active work may escalate; never a timeout fallback on its own.
    if (!exited && forceAfterMs !== undefined && !forceTimer) {
      forceTimer = setTimeout(() => { if (!exited) child.kill("SIGKILL"); }, forceAfterMs);
    }
    return exit;
  };
  const ready = new Promise((resolve, reject) => {
    const readReady = createCoreReadinessReader();
    const timer = setTimeout(() => {
      if (readySettled) return;
      readySettled = true;
      reject(new Error("Application readiness timed out; waiting for its exit before recovery"));
      stop(); // No SIGKILL, no assuming exit from signal delivery.
    }, 30_000);
    const failed = (error) => {
      clearTimeout(timer);
      if (!readySettled) { readySettled = true; reject(error); }
    };
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      if (readySettled) return;
      let next;
      try { next = readReady(chunk); }
      catch (error) { failed(error); stop(); return; }
      if (!next) return;
      try {
        onCredential(next.token);
        connection = next;
        readySettled = true;
        clearTimeout(timer);
        resolve(connection);
      } catch { failed(new Error("Invalid readiness envelope")); stop(); }
    });
    child.once("error", (error) => { failed(error); });
    child.stdout.on("error", failed);
    child.stderr.on("error", failed);
    child.once("close", (code, signal) => {
      exited = true;
      clearTimeout(forceTimer);
      connection = undefined;
      failed(new Error("Application exited before readiness"));
      resolveExit();
      onExit({ code, signal });
    });
  });
  // The host may fail to persist its child PID before awaiting readiness. Preserve the
  // rejection for its caller without allowing an unhandled rejection to kill the host.
  void ready.catch(() => {});
  // Stdout carries the readiness bearer and is never captured as a log.
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", onLog);
  child.stderr.pipe(process.stderr, { end: false });
  async function request(path, body) {
    if (!connection || exited) throw new Error("Application unavailable");
    const response = await fetch(new URL(path, connection.httpOrigin), {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${connection.token}`, "X-Promi-Lifecycle-Key": key, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(10_000), redirect: "error",
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("Application lifecycle check failed");
    }
    return response;
  }
  return {
    pid: child.pid,
    get connection() { return connection; },
    ready,
    async health() { await (await request("/health")).arrayBuffer(); },
    async drain(paused, options) {
      const response = await request(options?.inspect ? "/app/lifecycle/drain?capabilities=1" : "/app/lifecycle/drain", paused === undefined ? undefined : { paused, ...(options?.notice ? { notice: true } : {}), ...(options?.interrupt ? { interrupt: options.interrupt } : {}) });
      const result = drainSchema.parse(await response.json());
      if (paused !== undefined && result.paused !== paused) throw new Error("Invalid application drain response");
      return result;
    },
    stop,
  };
}
