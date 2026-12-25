import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, open, realpath, unlink } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { record } from "./driver.ts";
import { DriverError, environment, installed, macLocation, type Build } from "./install.ts";

const exec = promisify(execFile);
const steps = [
  { name: "Accessibility", pane: "Privacy_Accessibility", why: "This lets Cua Driver read controls, click and type." },
  { name: "Screen & System Audio Recording", pane: "Privacy_ScreenCapture", why: "This lets Cua Driver take screenshots. Promi does not request audio." },
] as const;
type Step = typeof steps[number];
type Guide = {
  current(): void;
  confirm(title: string, message: string, label: string): Promise<void>;
  progress(message: string): void;
};

// Mirror the pinned CLI's launchservices_permission_host, targeting the exact
// verified user bundle. `permissions status` may query a shared daemon or a
// different /Applications copy. `permissions grant` also takes a screenshot.
async function permissionHost(item: Build, temp: string, request: boolean, signal: AbortSignal, current: () => void) {
  if (!await installed(item, signal)) throw new DriverError("Cua Driver is missing. Run computer setup again.");
  const path = join(temp, `cua-driver-permissions-${randomUUID()}.json`);
  const file = await open(path, "wx+", 0o600);
  try {
    current(); signal.throwIfAborted();
    await exec("/usr/bin/open", ["-n", "-W", "-g", "--env", `TMPDIR=${temp}`, "--env", "DO_NOT_TRACK=1",
      "--env", "CUA_DRIVER_RS_TELEMETRY_ENABLED=false", "--env", "CUA_DRIVER_RS_UPDATE_CHECK=false", item.app,
      "--args", "__permissions-host-request", "--result-file", path, ...(request ? [] : ["--status-only"])],
    { env: environment(), signal, timeout: request ? 90000 : 15000 });
    const stat = await file.stat();
    if (stat.size < 1 || stat.size > 65536 || stat.nlink !== 1 || (stat.mode & 0o077) !== 0) throw new Error();
    const result = record(JSON.parse(await file.readFile({ encoding: "utf8", signal })));
    const status = record(result.structuredContent), source = record(status.source);
    if (result.isError || source.attribution !== "driver-daemon" || source.bundle_id !== "com.trycua.driver"
      || source.executable !== await realpath(item.binary) || typeof status.accessibility !== "boolean"
      || typeof status.screen_recording !== "boolean") throw new Error();
    return !status.accessibility ? steps[0] : !status.screen_recording ? steps[1] : undefined;
  } finally {
    try { await file.close(); } finally { await unlink(path); }
  }
}

function instructions(step: Step) {
  return `In System Settings → Privacy & Security → ${step.name}, turn on Cua Driver. If missing, click +, press ⇧⌘G, paste ${macLocation} and press Return. Only approve Cua Driver, never Node or Terminal.`;
}

// Cua requires its private macOS temporary directory, not a launcher override.
async function permissionTemp(signal: AbortSignal) {
  try {
    const { stdout } = await exec("/usr/bin/getconf", ["DARWIN_USER_TEMP_DIR"], { env: environment(), signal, timeout: 5000 });
    const dir = await realpath(stdout.trim());
    const stat = await lstat(dir);
    if (stat.isDirectory() && stat.uid === process.getuid?.() && !(stat.mode & 0o077)) return dir;
  } catch { signal.throwIfAborted(); }
  throw new DriverError("Could not locate the private Mac permissions check folder. Setup stopped.");
}

export async function guideMac(item: Build, signal: AbortSignal, guide: Guide) {
  await guide.confirm("Check Cua Driver’s Mac permissions?",
    `Run the signed helper at ${macLocation} to check Accessibility and Screen Recording. I’ll guide you through any missing switches here. No screenshots, input or computer session.`, "Check permissions");
  const temp = await permissionTemp(signal);
  async function probe(request = false) {
    guide.current();
    try { return await permissionHost(item, temp, request, signal, guide.current); }
    catch (error) {
      signal.throwIfAborted();
      if (error instanceof DriverError) throw error;
      throw new DriverError("Could not verify Cua Driver’s own permissions. Finish any visible Cua Driver prompt, then resume computer setup. Do not grant access to Node or Terminal.");
    }
  }
  let next = await probe();
  for (const [index, step] of steps.entries()) {
    if (next !== step) continue;
    const prefix = index === 0 ? "" : "Accessibility is on. ";
    const action = `Turn on Cua Driver in System Settings → Privacy & Security → ${step.name}. Never approve Node or Terminal.`;
    await guide.confirm(`Step ${index + 1} of 2 · ${step.name}`,
      `${prefix}${step.why} This Mac permission stays on until you revoke it.\n\n${action} Return to chat after switching it on. I’ll check for about a minute.`, "Open System Settings");
    // The switch may have changed while the chat confirmation was visible.
    next = await probe();
    if (next !== step) continue;
    guide.progress(action);
    await probe(true);
    next = await probe();
    if (next !== step) continue;
    guide.current(); signal.throwIfAborted();
    try {
      await exec("/usr/bin/open", [`x-apple.systempreferences:com.apple.preference.security?${step.pane}`],
        { env: environment(), signal, timeout: 10000 });
    } catch {
      signal.throwIfAborted();
      throw new DriverError(`Could not open System Settings. ${instructions(step)} Then resume computer setup.`);
    }
    // macOS caches denials per process. Only repeat fresh, passive checks.
    const until = performance.now() + 60000;
    for (let attempt = 0; next === step && performance.now() < until; attempt++) {
      await delay(attempt < 3 ? 1500 : 4000, undefined, { signal });
      next = await probe();
    }
    if (next === step) break;
  }
  if (next) throw new DriverError(`Setup paused. ${instructions(next)} Then ask to resume computer setup. No target was opened.`);
  guide.progress("Accessibility and Screen Recording are on for Cua Driver. No screenshot was taken.");
}
