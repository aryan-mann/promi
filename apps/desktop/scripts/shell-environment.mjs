import { spawn } from "node:child_process";
import { userInfo } from "node:os";

const DEFAULT_TIMEOUT_SECONDS = 30;
const MARKER = "__PROMI_LOGIN_SHELL_ENVIRONMENT__";
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
/** Describe the capturing shell itself, not the user's environment. */
const SHELL_ONLY_NAMES = new Set(["PWD", "OLDPWD", "SHLVL", "_"]);

/** `PROMI_SHELL_ENV_TIMEOUT` in seconds; `0` turns loading off. */
export function shellEnvironmentTimeoutMs(env = process.env) {
  const configured = env.PROMI_SHELL_ENV_TIMEOUT?.trim();
  if (!configured) return DEFAULT_TIMEOUT_SECONDS * 1000;
  const seconds = Number(configured);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds * 1000) : DEFAULT_TIMEOUT_SECONDS * 1000;
}

/**
 * launchd does not set SHELL, so the account database is the reliable source. A service manager
 * starts Promi with almost no environment; the login shell is where users put PATH additions,
 * toolchain homes and credentials that commands run by Promi are expected to see.
 */
export function accountShell(env = process.env) {
  try {
    const shell = userInfo().shell;
    if (shell) return shell;
  } catch {
    // No account entry; fall back to the inherited value.
  }
  return env.SHELL?.trim() || undefined;
}

/**
 * Run the user's interactive login shell once and capture the environment it sets up. Never
 * includes variable values in the returned reason, because they routinely contain credentials.
 */
export async function readLoginShellEnvironment({
  env = process.env,
  shell = accountShell(env),
  timeoutMs = shellEnvironmentTimeoutMs(env),
  nodePath = process.execPath,
} = {}) {
  if (timeoutMs === 0) return { state: "skipped", reason: "PROMI_SHELL_ENV_TIMEOUT is 0" };
  if (!shell) return { state: "unavailable", reason: "no login shell is configured for this account" };
  // Node prints the environment so rc-file output and shell-specific `env` flags cannot corrupt it.
  const script = `process.stdout.write("\\n${MARKER}" + JSON.stringify(process.env))`;
  const command = `${shellQuote(nodePath)} -e ${shellQuote(script)}`;
  const outcome = await new Promise((resolveOutcome) => {
    let child;
    try {
      child = spawn(shell, ["-l", "-i", "-c", command], {
        env,
        stdio: ["ignore", "pipe", "ignore"],
        detached: true,
      });
    } catch (error) {
      resolveOutcome({ error: error instanceof Error ? error.message : String(error) });
      return;
    }
    const chunks = [];
    let size = 0;
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveOutcome(result);
    };
    // rc files can start background jobs; kill the whole group, not just the shell.
    const killGroup = () => {
      try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
    };
    const timer = setTimeout(() => {
      killGroup();
      finish({ timedOut: true });
    }, timeoutMs);
    child.stdout.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_OUTPUT_BYTES) {
        killGroup();
        finish({ error: "it printed too much output" });
        return;
      }
      chunks.push(chunk);
    });
    child.once("error", (error) => finish({ error: error.message }));
    child.once("close", (code, signal) => {
      finish({ code, signal, stdout: Buffer.concat(chunks).toString("utf8") });
    });
  });

  if (outcome.timedOut) {
    return { state: "unavailable", shell, reason: `${shell} did not finish within ${formatSeconds(timeoutMs)}` };
  }
  if (outcome.error) return { state: "unavailable", shell, reason: `${shell} could not run: ${outcome.error}` };
  const environment = parseEnvironment(outcome.stdout);
  if (environment) return { state: "loaded", shell, environment };
  const ended = outcome.signal ? `was stopped by ${outcome.signal}` : `exited with status ${String(outcome.code)}`;
  return { state: "unavailable", shell, reason: `${shell} ${ended} without printing its environment` };
}

/** Login-shell variables underneath the ones the service manager set for Promi. */
export function mergeServiceEnvironment(shellEnvironment, serviceEnvironment) {
  const merged = {};
  for (const [name, value] of Object.entries(shellEnvironment)) {
    if (!SHELL_ONLY_NAMES.has(name)) merged[name] = value;
  }
  for (const [name, value] of Object.entries(serviceEnvironment)) {
    if (typeof value === "string") merged[name] = value;
  }
  return merged;
}

function parseEnvironment(stdout) {
  const start = stdout.lastIndexOf(MARKER);
  if (start === -1) return undefined;
  try {
    const parsed = JSON.parse(stdout.slice(start + MARKER.length));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const entries = Object.entries(parsed);
    return entries.every(([, value]) => typeof value === "string") ? Object.fromEntries(entries) : undefined;
  } catch {
    return undefined;
  }
}

function shellQuote(value) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function formatSeconds(milliseconds) {
  const seconds = milliseconds / 1000;
  return `${Number.isInteger(seconds) ? String(seconds) : seconds.toFixed(1)} second${seconds === 1 ? "" : "s"}`;
}
