import { spawn } from "node:child_process";

export const TAILSCALE_COMMAND_TIMEOUT_MS = 10_000;
export const TAILSCALE_WHOIS_TTL_MS = 5 * 60_000;

/**
 * Run the Tailscale CLI without a shell. A hung daemon or CLI is killed after
 * `timeoutMs` and rejects, so no request or startup step waits on it forever.
 */
export function runTailscaleCommand(binary, args, { cwd, env, inheritOutput = false, timeoutMs = TAILSCALE_COMMAND_TIMEOUT_MS } = {}) {
  return new Promise((resolveCommand, reject) => {
    const child = spawn(binary, args, {
      cwd,
      env,
      stdio: inheritOutput ? ["ignore", "inherit", "inherit"] : ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout?.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(new Error(`Could not run "${binary}". Install the CLI or set TAILSCALE_BIN. ${error.message}`));
    });
    // "close", not "exit": a large output can still be arriving when the process exits.
    child.once("close", (exitCode, signal) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new Error(`"${binary} ${args[0] ?? ""}" did not finish within ${Math.ceil(timeoutMs / 1000)} seconds.`));
        return;
      }
      resolveCommand({ exitCode, signal, stdout, stderr });
    });
  });
}

/**
 * Deduplicates concurrent lookups and remembers only identities for a bounded
 * time. A missing identity or failed lookup is never cached, so a restarted
 * daemon or rejoining peer is admitted on its next request.
 */
export function createTailscaleWhoisCache({ lookup, ttlMs = TAILSCALE_WHOIS_TTL_MS, now = Date.now }) {
  const entries = new Map();
  const forget = (address, entry) => {
    if (entries.get(address) === entry) entries.delete(address);
  };
  return function readTailscaleWhois(address) {
    const cached = entries.get(address);
    if (cached && (cached.expiresAt === undefined || cached.expiresAt > now())) return cached.identity;
    const at = now();
    for (const [key, entry] of entries) {
      if (entry.expiresAt !== undefined && entry.expiresAt <= at) entries.delete(key);
    }
    const entry = { identity: undefined, expiresAt: undefined };
    entry.identity = Promise.resolve().then(() => lookup(address)).then((identity) => {
      if (identity && entries.get(address) === entry) entry.expiresAt = now() + ttlMs;
      else forget(address, entry);
      return identity;
    }, (error) => {
      forget(address, entry);
      throw error;
    });
    entries.set(address, entry);
    return entry.identity;
  };
}
