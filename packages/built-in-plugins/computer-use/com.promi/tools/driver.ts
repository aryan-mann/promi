import { execFile, spawn } from "node:child_process";
import { lstat, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { build, DriverError, environment, installed, mac } from "./install.ts";
import { version } from "./releases.ts";

export class StopUnconfirmed extends DriverError {}
export type RecordValue = Record<string, unknown>;
export function record(value: unknown): RecordValue {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new DriverError("Unexpected Cua response. Check the current state before retrying.");
  return value as RecordValue;
}
export function rows(value: unknown) { return Array.isArray(value) ? value.map(record) : []; }
export type Scope = { kind: "discovery" } | { kind: "window"; pid: number; window: number } | { kind: "browser"; origin: string };
// Binding the freshly launched PID is itself an application observation in bounded
// mode. Only the browser adapter can list its windows; no native input or capture.
async function browserApps() {
  if (mac) return ["com.google.Chrome", "com.microsoft.edgemac", "org.chromium.Chromium"].map(bundle_id => ({ bundle_id, windows: "all" }));
  const paths = process.platform === "win32"
    ? [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA].flatMap(base => base ? [
        join(base, "Google/Chrome/Application/chrome.exe"), join(base, "Microsoft/Edge/Application/msedge.exe"),
      ] : [])
    : ["/opt/google/chrome/chrome", "/usr/lib/chromium/chromium", "/usr/lib/chromium-browser/chromium-browser", "/opt/microsoft/msedge/msedge"];
  const files = new Set<string>();
  for (const path of paths) {
    const executable = await realpath(path).catch(() => undefined);
    if (executable) files.add(executable);
  }
  if (!files.size) throw new DriverError("No supported local Chrome, Chromium or Edge installation was found.");
  return [...files].map(executable => ({ executable, windows: "all" }));
}
async function limits(scope: Scope, control: boolean) {
  const tools = ["check_permissions", "end_session"];
  const resources: RecordValue = {};
  if (scope.kind === "browser") {
    tools.push("browser_prepare", "list_windows", "get_browser_state", "browser_navigate");
    if (control) tools.push("browser_click", "browser_type", "browser_pointer");
    resources.apps = await browserApps();
    resources.browser = { profiles: [{ kind: "isolated_new" }], origins: ["about:blank", scope.origin] };
  } else if (scope.kind === "window") {
    tools.push("get_window_state");
    if (control) tools.push("click", "type_text", "press_key", "scroll");
    resources.desktop = { windows: [{ pid: scope.pid, window_id: scope.window }] };
  } else {
    tools.push("list_windows");
    resources.desktop = { display: true };
  }
  return { version: 3, expires_after: "5m", idle_timeout: "2m", resources, allow: { tools } };
}
const exec = promisify(execFile);
const failure = () => new DriverError("Computer connection ended. An action may have run; check the result before doing anything again.");
export class PermissionError extends DriverError {
  constructor() { super("Cua Driver could not access this Mac. Run computer setup to check its permissions. Do not repeat an uncertain action."); }
}

/** One private stdio connection per grant, exactly one in-flight operation. Nothing printed by the helper is logged. */
export async function connect(cache: string, scope: Scope, signal: AbortSignal, control = false) {
  const item = build(cache);
  if (!await installed(item, signal)) throw new DriverError("Run computer setup first.");
  const grant = await limits(scope, control);
  const work = await mkdtemp(join(mac ? "/private/tmp" : tmpdir(), "promi-cua-"));
  const manifest = join(work, "grant.json"), socket = join(work, "service"), pidfile = join(work, "pid");
  const env = { ...environment(), CUA_DRIVER_PERMISSION_MODE: "bounded", CUA_DRIVER_CAPABILITY_MANIFEST_FILE: manifest, CUA_DRIVER_CAPABILITY_MANIFEST_APPROVED: "1" };
  let daemon: number | undefined;
  let launched = false;
  let child: ReturnType<typeof spawn> | undefined;
  let ended: Promise<void> | undefined;
  let closing: Promise<void> | undefined;
  function close() {
    return closing ??= (async () => {
      const stops: Promise<unknown>[] = [];
      child?.stdin?.end();
      if (child && ended) {
        const kill = setTimeout(() => child?.kill(), 1500);
        const force = setTimeout(() => child?.kill("SIGKILL"), 3500);
        stops.push(Promise.race([ended, delay(4500, undefined, { ref: false }).then(() => { throw failure(); })])
          .finally(() => { clearTimeout(kill); clearTimeout(force); }));
      }
      if (daemon) {
        stops.push(exec(item.binary, ["stop", "--socket", socket, "--expected-pid", String(daemon)], { env: environment(), timeout: 5000 }));
      }
      const settled = await Promise.allSettled(stops);
      if ((launched && !daemon) || settled.some(s => s.status === "rejected")) throw new StopUnconfirmed("Could not confirm Cua Driver shutdown. Check the helper before reconnecting.");
      await rm(work, { recursive: true, force: true });
    })();
  }
  try {
    await writeFile(manifest, JSON.stringify(grant), { flag: "wx", mode: 0o600, signal });
    signal.throwIfAborted();
    if (mac) {
      // LaunchServices, not Node, owns macOS consent. Never modify or stop a shared driver.
      launched = true;
      await exec("/usr/bin/open", ["-n", "-g", "--env", "DO_NOT_TRACK=1", "--env", "CUA_DRIVER_RS_TELEMETRY_ENABLED=false", "--env", "CUA_DRIVER_RS_UPDATE_CHECK=false", item.app,
        "--args", "serve", "--socket", socket, "--pid-file", pidfile, "--permission-mode", "bounded", "--capability-manifest", manifest,
        "--approve-capability-manifest", "--no-automation-prompts", "--no-permissions-gate"], { env: environment(), timeout: 10000 });
      for (let i = 0; i < 100; i++) {
        const pid = Number(await readFile(pidfile, "utf8").catch(() => ""));
        if (Number.isSafeInteger(pid) && pid > 1) { daemon = pid; break; }
        await delay(100);
      }
      if (!daemon) throw new DriverError("The signed Cua app did not start. Check macOS permission prompts before trying again.");
      const endpoint = await lstat(socket);
      if (!endpoint.isSocket() || endpoint.uid !== process.getuid?.() || (endpoint.mode & 0o077) !== 0) throw failure();
    }
    signal.throwIfAborted();
    // Embedded proxy refuses auto-start on an absent socket. No explicit endpoint on direct runtimes.
    const proc = child = spawn(item.binary, mac ? ["mcp", "--socket", socket] : ["mcp", "--direct", "--legacy-mcp"], {
      cwd: work, env: mac ? { ...env, CUA_DRIVER_EMBEDDED: "1" } : env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true,
    });
    let pending: { id: number; finish(value?: RecordValue): void } | undefined;
    let next = 0, buffer = "", dead = false;
    const disconnect = () => { dead = true; pending?.finish(); };
    proc.on("error", disconnect); proc.stdin.on("error", disconnect); proc.stdout.on("error", disconnect);
    ended = new Promise(resolve => proc.once("close", () => { disconnect(); resolve(); }));
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (data: string) => {
      buffer += data;
      if (buffer.length > 16 * 1024 * 1024) { disconnect(); proc.kill(); return; }
      let i: number;
      while ((i = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, i); buffer = buffer.slice(i + 1);
        try {
          const msg = record(JSON.parse(line));
          if (pending && msg.id === pending.id && msg.jsonrpc === "2.0") pending.finish(record(msg.result));
        } catch { disconnect(); proc.kill(); return; }
      }
    });
    const send = (body: RecordValue) => proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...body })}\n`);
    function request(method: string, params: RecordValue, cancel: AbortSignal): Promise<RecordValue> {
      cancel.throwIfAborted();
      if (pending || closing || dead) throw failure();
      return new Promise((resolve, reject) => {
        const id = ++next;
        const timer = setTimeout(abort, 12000);
        function abort() { disconnect(); void close().catch(() => {}); }
        cancel.addEventListener("abort", abort, { once: true });
        pending = { id, finish(value) {
          clearTimeout(timer); cancel.removeEventListener("abort", abort); pending = undefined;
          if (value) resolve(value); else reject(failure());
        } };
        send({ id, method, params });
      });
    }
    const hello = await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "promi", version: "1" } }, signal);
    const server = record(hello.serverInfo);
    if (hello.protocolVersion !== "2025-06-18" || server.name !== "cua-driver" || server.version !== version) throw failure();
    send({ method: "notifications/initialized", params: {} });
    async function call(name: string, args: RecordValue, cancel: AbortSignal) {
      if (!grant.allow.tools.includes(name)) throw new DriverError("Outside the approved computer scope.");
      // Cua requires the same explicit public lifecycle label on browser calls.
      const argsForTool = name === "list_windows" || name === "check_permissions" ? args : { ...args, session: "promi" };
      const result = await request("tools/call", { name, arguments: argsForTool }, cancel);
      if (result.isError || !result.structuredContent) {
        const text = rows(result.content).map(b => String(b.text ?? "")).join(" ");
        if (mac && /permissions_pending|accessibility|screen recording|tcc/i.test(text)) throw new PermissionError();
        const code = text.match(/\b(?:browser_[a-z_]+|permission_denied|policy_denied|background_unavailable|stale_snapshot)\b/)?.[0];
        throw new DriverError(`Cua declined ${name}${code ? ` (${code})` : ""}. Check the target and current state; do not retry input automatically.`);
      }
      const image = rows(result.content).find(b => b.type === "image");
      return { data: record(result.structuredContent), image };
    }
    if (mac) {
      // Chat owns setup. This fresh daemon must independently prove both
      // grants before any target operation; never fall back to the caller.
      const state = await request("tools/call", { name: "check_permissions", arguments: { prompt: false } }, signal);
      if (state.isError) throw new PermissionError();
      const status = record(state.structuredContent), source = record(status.source);
      if (source.attribution !== "driver-daemon" || source.pid !== daemon || source.bundle_id !== "com.trycua.driver"
        || source.executable !== await realpath(item.binary)) {
        throw new DriverError("Cua is not using its own macOS permissions. Do not grant access to Node or the terminal.");
      }
      if (status.accessibility !== true || status.screen_recording !== true) throw new PermissionError();
    }
    let teardown: Promise<void> | undefined;
    return { call, close() {
      return teardown ??= (async () => {
        let acknowledged = false;
        if (scope.kind !== "discovery" && !closing && !dead && !pending) {
          try { acknowledged = (await call("end_session", {}, AbortSignal.timeout(2000))).data.active === false; }
          catch { /* Still terminate the private transport before reporting the failure. */ }
        }
        await close();
        if (scope.kind === "browser" && !acknowledged) throw new StopUnconfirmed("Could not confirm cleanup of the temporary browser. Check it before reconnecting.");
      })();
    } };
  } catch (error) {
    await close(); throw error;
  }
}
export type Driver = Awaited<ReturnType<typeof connect>>;
