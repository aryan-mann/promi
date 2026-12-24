import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, rename, rm } from "node:fs/promises";
import { join } from "node:path";

const FILE = "tailscale-serve.json";
const MAX = 8192;
const messages = {
  config: "Remote access settings are unsafe or unreadable. Repair the private tailscale-serve.json file before retrying.",
  cli: "Tailscale is unavailable. Install Tailscale, start it and sign in, then retry.",
  ready: "Tailscale must be running on an untagged, user-owned device. Sign in and retry.",
  https: "Enable HTTPS certificates for this device in the Tailscale admin console, then retry.",
  occupied: "That HTTPS port is already in use. Choose a different port.",
  conflict: "Tailscale Serve configuration conflicts with Promi. Review existing Serve and Funnel settings before retrying.",
  verify: "The saved Promi Serve route could not be verified. Review Tailscale Serve settings and explicitly retry.",
  cleanup: "Remote access is denied locally, but its Serve route could not be removed. Review Tailscale Serve settings and retry turning it off.",
  save: "Remote access settings could not be saved. Check the private profile directory and retry.",
  ingress: "The private remote listener could not start. Check the saved port and retry.",
  unconfirmed: "Tailscale did not respond while checking remote access. It stays on; check again shortly.",
};
const fail = (key) => { throw Object.assign(new Error(messages[key]), { safeKey: key }); };
const object = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const keys = (v, allowed) => object(v) && Object.keys(v).every((k) => allowed.includes(k));
const portValid = (v) => Number.isInteger(v) && v > 0 && v <= 65535;
// ASCII email identity: trim outer ASCII spaces only; never accept internal whitespace,
// controls, display names, multiple identities or non-ASCII lookalikes.
function login(value, empty = false) {
  if (typeof value !== "string" || value.length > 254 || /[^\x20-\x7e]/.test(value)) return null;
  const normalized = value.trim().toLowerCase();
  if (!normalized && empty) return "";
  return /^[a-z0-9.!#$%&'*+\-/=?^_`{|}~]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(normalized) ? normalized : null;
}
function originValid(value) {
  return typeof value === "string" && value.length <= 261 && /^https:\/\/[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(value);
}
export function serveOrigin(dns, port) {
  const base = "https://" + dns;
  if (!portValid(port) || !originValid(base) || new URL(base).origin !== base) fail("ready");
  return port === 443 ? base : base + ":" + port;
}
function configValid(v, desktop) {
  return keys(v, ["version", "revision", "enabled", "allowedLogin", "receipt", ...(desktop ? ["httpsPort"] : [])]) && v.version === 1 &&
    (!desktop || portValid(v.httpsPort)) &&
    typeof v.revision === "string" && /^[a-f0-9-]{36}$/.test(v.revision) && typeof v.enabled === "boolean" &&
    login(v.allowedLogin, true) === v.allowedLogin && (v.receipt === null ||
      (keys(v.receipt, ["origin", "port"]) && portValid(v.receipt.port) && typeof v.receipt.origin === "string" &&
        serveOrigin(new URL(v.receipt.origin).hostname, v.httpsPort ?? 443) === v.receipt.origin));
}
function safeInfo(info, directory = false) {
  return (directory ? info.isDirectory() : info.isFile()) && !info.isSymbolicLink() &&
    (typeof process.getuid !== "function" || info.uid === process.getuid()) && (info.mode & 0o077) === 0 &&
    (directory || (info.size <= MAX && info.nlink === 1));
}

export function inspectServeRoute(s, origin, allowMissingRoot = false) {
  if (!keys(s, ["TCP", "Web", "AllowFunnel"]) ||
      (s.TCP !== undefined && !object(s.TCP)) || (s.Web !== undefined && !object(s.Web)) ||
      (s.AllowFunnel !== undefined && !object(s.AllowFunnel))) fail("conflict");
  if (Object.values(s.AllowFunnel ?? {}).some((v) => v !== false)) fail("conflict");
  const url = new URL(origin);
  const port = url.port || "443";
  const host = url.hostname + ":" + port;
  const webKeys = Object.keys(s.Web ?? {}).filter((k) => k.endsWith(":" + port));
  if (webKeys.some((k) => k !== host)) fail("conflict");
  const tcp = s.TCP?.[port];
  const web = s.Web?.[host];
  if (tcp === undefined && web === undefined) return null;
  if (!keys(tcp, ["HTTPS"]) || tcp.HTTPS !== true || !keys(web, ["Handlers"]) || !object(web.Handlers)) fail("conflict");
  const root = web.Handlers["/"];
  if (root === undefined) {
    if (allowMissingRoot) return null;
    fail("conflict");
  }
  if (!keys(root, ["Proxy"]) || typeof root.Proxy !== "string") fail("conflict");
  return root.Proxy;
}

/** Plain Node, no shell. stdout only; command errors are never exposed to callers. */
export async function createTailscaleServe({ directory, binary = "tailscale", run, startIngress, closeConnections, desktop = false }) {
  const execute = run ?? ((args) => new Promise((resolve, reject) => {
    const child = execFile(binary, args, { timeout: 10000, maxBuffer: 1024 * 1024, encoding: "utf8", windowsHide: true },
      (error, stdout) => error ? reject(error) : resolve(stdout));
    child.stdin?.end();
  }));
  const path = join(directory, FILE);
  let config = { version: 1, revision: randomUUID(), enabled: false, allowedLogin: "", receipt: null, ...(desktop ? { httpsPort: 1337 } : {}) };
  let broken = false;
  let ingress;
  let verified = false;
  let closed = false;
  let message = null;
  let state = "off";
  let queue = Promise.resolve();
  const serial = (fn) => {
    const operation = queue.then(fn);
    queue = operation.catch(() => {});
    return operation;
  };
  function revoke() {
    verified = false;
    // Both hooks may own sockets (HTTP keep-alive and upgraded connections).
    try { ingress?.closeConnections(); } catch { /* authorization is already revoked */ }
    try { closeConnections?.(); } catch { /* authorization is already revoked */ }
  }
  function report(key) {
    revoke(); state = "error"; message = messages[key] ?? messages.cli;
  }
  function snapshot() {
    return { supported: true, revision: config.revision, enabled: config.enabled, allowedLogin: config.allowedLogin,
      origin: config.receipt?.origin ?? null, state, message, ...(desktop ? { httpsPort: config.httpsPort } : {}) };
  }
  async function read() {
    try {
      const parent = await lstat(directory);
      if (!safeInfo(parent, true)) fail("config");
      const entry = await lstat(path);
      if (!safeInfo(entry)) fail("config");
      let handle;
      try {
        handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        const opened = await handle.stat();
        if (!safeInfo(opened) || opened.dev !== entry.dev || opened.ino !== entry.ino) fail("config");
        const bytes = await handle.readFile();
        if (bytes.length > MAX) fail("config");
        const parsed = JSON.parse(bytes.toString("utf8"));
        if (!configValid(parsed, desktop)) fail("config");
        return parsed;
      } finally { await handle?.close(); }
    } catch (error) {
      if (error.code === "ENOENT") return null;
      fail("config");
    }
  }
  async function save(next) {
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      if (!safeInfo(await lstat(directory), true)) fail("save");
      // Refuse replacing a changed, malformed, linked or unsafe destination.
      const current = await read();
      if (current && current.revision !== config.revision) {
        throw Object.assign(new Error("Remote access settings changed. Reload before retrying."), { code: "revision_conflict" });
      }
      const handle = await open(temporary, "wx", 0o600);
      try { await handle.writeFile(`${JSON.stringify(next)}\n`); await handle.sync(); } finally { await handle.close(); }
      await rename(temporary, path);
      const parent = await open(directory, "r");
      try { await parent.sync(); } finally { await parent.close(); }
      config = next;
    } catch (error) {
      if (error.code === "revision_conflict") throw error;
      fail("save");
    } finally { await rm(temporary, { force: true }).catch(() => {}); }
  }
  async function json(args) {
    try {
      const text = await execute(args);
      if (typeof text !== "string" || Buffer.byteLength(text) > 1024 * 1024) fail("cli");
      const value = JSON.parse(text);
      if (!object(value)) fail("cli");
      return value;
    } catch { fail("cli"); }
  }
  const ownerLogin = (s) => login(s.User?.[String(s.Self?.UserID)]?.LoginName);
  async function daemonStatus() {
    // Self-only status stays far below the output bound on large tailnets. Older
    // daemons without --peers, or without the owner's profile in it, need full status.
    try {
      const s = await json(["status", "--peers=false", "--json"]);
      if (ownerLogin(s)) return s;
    } catch { /* retried below */ }
    return json(["status", "--json"]);
  }
  async function preflight(httpsPort = config.httpsPort ?? 443) {
    const s = await daemonStatus();
    const dns = typeof s.Self?.DNSName === "string" ? s.Self.DNSName.replace(/\.$/, "").toLowerCase() : "";
    const owner = ownerLogin(s);
    if (s.BackendState !== "Running" || !owner || !originValid(`https://${dns}`) ||
        (s.Self?.Tags !== undefined && (!Array.isArray(s.Self.Tags) || s.Self.Tags.length))) fail("ready");
    if (!Array.isArray(s.CertDomains) || !s.CertDomains.some((d) => typeof d === "string" && d.replace(/\.$/, "").toLowerCase() === dns)) fail("https");
    return { origin: serveOrigin(dns, httpsPort), owner };
  }
  const target = () => config.receipt ? `http://127.0.0.1:${config.receipt.port}` : null;
  async function bind(origin) {
    if (ingress) return;
    try {
      ingress = await startIngress({ origin, authorize, ...(config.receipt ? { port: config.receipt.port } : {}) });
      if (!portValid(ingress.port) || (config.receipt && ingress.port !== config.receipt.port)) {
        await ingress.close(); ingress = undefined; fail("ingress");
      }
    } catch { fail("ingress"); }
  }
  function authorize(request) {
    if (closed || !verified || !config.enabled || !config.allowedLogin) return false;
    const headers = request?.headers;
    if (!object(headers)) return false;
    const identities = Object.entries(headers).filter(([key]) => key.toLowerCase() === "tailscale-user-login");
    if (identities.length !== 1) return false;
    // Tagged nodes have no user identity; never admit a supplied tag identity.
    if (Object.keys(headers).some((key) => ["tailscale-user-tags", "tailscale-funnel-request"].includes(key.toLowerCase()))) return false;
    return login(identities[0][1]) === config.allowedLogin;
  }
  async function checkExisting() {
    const ready = await preflight();
    if (!config.receipt || ready.origin !== config.receipt.origin || ready.owner !== config.allowedLogin) fail("verify");
    const route = inspectServeRoute(await json(["serve", "status", "--json"]), ready.origin);
    if (route !== target()) fail("verify");
    return ready;
  }
  async function cleanup() {
    if (!config.receipt) return;
    try {
      const route = inspectServeRoute(await json(["serve", "status", "--json"]), config.receipt.origin, true);
      if (route !== null && route !== target()) fail("conflict");
      if (route !== null) {
        await execute(["serve", "--https=" + (config.httpsPort ?? 443), "--set-path=/", "off"]);
        if (inspectServeRoute(await json(["serve", "status", "--json"]), config.receipt.origin, true) !== null) fail("cleanup");
      }
      await save({ ...config, receipt: null });
    } catch { fail("cleanup"); }
  }
  async function status() {
    return serial(async () => {
      if (closed || broken) return snapshot();
      if (config.enabled) {
        try {
          await checkExisting();
          // Status may revoke but may never re-admit after a failed check or retry.
          if (verified) { state = "on"; message = null; }
        } catch (error) {
          // A failed or hung CLI proves nothing about the route or owner. Only a
          // verified mismatch revokes; the next successful check clears the notice.
          if (error.safeKey !== "cli") report(error.safeKey);
          else if (verified) message = messages.unconfirmed;
        }
      }
      return snapshot();
    });
  }
  function update(input) {
    if (!object(input) || (desktop && !portValid(input.httpsPort)) || typeof input.enabled !== "boolean" || login(input.allowedLogin, true) === null ||
        typeof input.revision !== "string" || input.revision.length > 64) return Promise.reject(new Error("Invalid remote access settings."));
    const allowedLogin = login(input.allowedLogin, true);
    if (input.revision === config.revision && (!input.enabled || allowedLogin !== config.allowedLogin)) revoke();
    return serial(async () => {
      if (closed) throw new Error("Remote access controller is closed.");
      if (broken) return snapshot();
      const disk = await read().catch(() => { broken = true; report("config"); });
      if (broken) return snapshot();
      if (input.revision !== config.revision || (disk && disk.revision !== config.revision)) {
        throw Object.assign(new Error("Remote access settings changed. Reload before retrying."), { code: "revision_conflict" });
      }
      revoke();
      try {
        // Desired off is durable before even inspecting the daemon.
        if (!input.enabled) {
          await save({ ...config, revision: randomUUID(), enabled: false, allowedLogin });
          // Keep the deny-all listener/port reserved if route removal is uncertain:
          // freeing it could forward stale Serve traffic to an unrelated future listener.
          await cleanup();
          await ingress?.close(); ingress = undefined;
          state = "off"; message = null;
        } else {
          const port = desktop ? input.httpsPort : 443;
          const ready = await preflight(port);
          const selected = allowedLogin || ready.owner;
          if (selected !== ready.owner) fail("ready");
          if (config.receipt && config.receipt.origin !== ready.origin) fail("conflict");
          const routes = await json(["serve", "status", "--json"]);
          if (desktop && !config.receipt && (routes.TCP?.[String(port)] ||
              Object.keys(routes.Web ?? {}).some(key => key.endsWith(":" + port)))) fail("occupied");
          const route = inspectServeRoute(routes, ready.origin);
          if (route !== null && route !== target()) fail(desktop ? "occupied" : "conflict");
          if (desktop && !config.receipt && ingress) { await ingress.close(); ingress = undefined; }
          await bind(ready.origin);
          // Receipt precedes mutation: a timeout/crash must not lose ownership evidence.
          await save({ ...config, revision: randomUUID(), enabled: true, allowedLogin: selected,
            ...(desktop ? { httpsPort: port } : {}), receipt: { origin: ready.origin, port: ingress.port } });
          if (closed) return snapshot();
          if (route !== target()) await execute(["serve", "--bg", "--https=" + port, "--set-path=/", "--yes=false", target()]);
          await checkExisting();
          if (!closed) { verified = true; state = "on"; message = null; }
        }
      } catch (error) {
        if (error?.code === "revision_conflict") throw error;
        report(error?.safeKey ?? "cli");
      }
      return snapshot();
    });
  }
  async function close() {
    closed = true; revoke();
    await serial(async () => {
      try {
        if (desktop && config.receipt) await stopDesktopRoute();
      } finally { await ingress?.close(); ingress = undefined; }
    });
  }
  // Only desktop sharing expires at quit. Browser launchers keep durable routes.
  async function stopDesktopRoute() {
    await save({ ...config, revision: randomUUID(), enabled: false });
    await cleanup();
  }
  try { config = (await read()) ?? config; } catch { broken = true; report("config"); }
  if (!broken && desktop && config.receipt) {
    // Reserve any stale listener port during cleanup after a crash. A previous
    // session's receipt is never permission to start sharing again.
    try {
      await bind(config.receipt.origin);
      await stopDesktopRoute();
      await ingress.close(); ingress = undefined;
    } catch (error) { report(error.safeKey); }
    return { status, update, authorize, close };
  }
  if (!broken && !config.enabled && config.receipt) {
    // A previous disable could not remove its route. Reserve its exact port as
    // deny-all on restart, without mutating Tailscale or claiming cleanup succeeded.
    try { await bind(config.receipt.origin); report("cleanup"); }
    catch (error) { report(error.safeKey); }
  }
  if (!broken && config.enabled) {
    try {
      if (!config.receipt) fail("verify");
      await bind(config.receipt.origin);
      await checkExisting();
      verified = true; state = "on";
    } catch (error) { report(error.safeKey); }
  }
  return { status, update, authorize, close };
}
