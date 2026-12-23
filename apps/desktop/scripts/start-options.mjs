import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline/promises";

export const DEFAULT_PORT = 1_337;

const USAGE = "Usage: promi start|start:bg [--tailscale | --local] [--port <1-65535>] [--new-password] [--yes]";
const MAC_TAILSCALE = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";

/**
 * Parse `promi start` / `promi start:bg` flags. Unset values stay undefined so an interactive
 * launch asks only about what the flags did not decide.
 */
export function parseStartOptions(values) {
  const options = { tailscale: undefined, port: undefined, newPassword: false, yes: false };
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    if (value === "--tailscale" || value === "--local") {
      const tailscale = value === "--tailscale";
      if (options.tailscale !== undefined && options.tailscale !== tailscale) throw new Error("Choose either --tailscale or --local, not both");
      options.tailscale = tailscale;
    } else if (value === "--port" || value.startsWith("--port=")) {
      const raw = value === "--port" ? values[++index] : value.slice("--port=".length);
      options.port = parsePort(raw);
      if (options.port === undefined) throw new Error(`--port needs a whole number from 1 to 65535${raw === undefined ? "" : `, got ${raw}`}`);
    } else if (value === "--new-password") {
      options.newPassword = true;
    } else if (value === "--yes" || value === "-y") {
      options.yes = true;
    } else {
      throw new Error(`Unknown option: ${value}\n${USAGE}`);
    }
  }
  return options;
}

/** A TCP port from text, or undefined when it is not a whole number from 1 to 65535. */
export function parsePort(raw) {
  if (typeof raw !== "string" || !/^\d{1,5}$/.test(raw.trim())) return undefined;
  const port = Number(raw.trim());
  return port >= 1 && port <= 65_535 ? port : undefined;
}

/** The binary Promi uses for Tailscale, matching the browser launcher. */
export function tailscaleBinary(env = process.env) {
  return env.TAILSCALE_BIN?.trim() || (process.platform === "darwin" && existsSync(MAC_TAILSCALE) ? MAC_TAILSCALE : "tailscale");
}

/** Whether Tailscale is installed, running and signed in on this computer. */
export function tailscaleReady(env = process.env, run = spawnSync) {
  // A large tailnet makes the full status megabytes long, so ask for this device only; older
  // clients without --peers fall back to the full status.
  for (const args of [["status", "--json", "--peers=false"], ["status", "--json"]]) {
    const result = run(tailscaleBinary(env), args, {
      encoding: "utf8", timeout: 5_000, maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"],
    });
    if (result.error?.code === "ENOENT") return false;
    if (result.error || result.status !== 0) continue;
    try {
      return JSON.parse(result.stdout)?.BackendState === "Running";
    } catch {
      return false;
    }
  }
  return false;
}

/** The port already chosen through the environment for the selected mode, if any. */
export function environmentPort(tailscale, env = process.env) {
  return parsePort(env[tailscale ? "PROMI_TAILSCALE_PORT" : "PROMI_PORT"] ?? "");
}

/**
 * Decide where and how Promi starts. With a terminal (and no --yes) it asks about anything the
 * flags left open, defaulting to Tailscale when it is ready. Without a terminal it uses only the
 * flags and environment, so scripts keep a predictable local default.
 */
export async function resolveStartOptions(options, {
  env = process.env,
  input = process.stdin,
  output = process.stderr,
  interactive = Boolean(input.isTTY && output.isTTY),
  hasPassword = false,
  isTailscaleReady = () => tailscaleReady(env),
} = {}) {
  const ask = interactive && !options.yes;
  let { tailscale, port } = options;
  let newPassword = options.newPassword;

  if (tailscale === undefined) {
    if (!ask && !options.yes) {
      tailscale = false;
    } else {
      const ready = isTailscaleReady();
      if (!ask) {
        tailscale = ready;
      } else {
        output.write(ready
          ? "\nTailscale lets you open Promi from your own devices over HTTPS. Other people cannot sign in.\n"
          : "\nTailscale is not running or not signed in here, so Promi defaults to this computer only.\n");
        tailscale = await askYesNo("Use Tailscale?", ready, { input, output });
      }
    }
  }

  if (port === undefined) {
    const fallback = environmentPort(tailscale, env) ?? DEFAULT_PORT;
    port = ask ? await askPort(fallback, { input, output }) : fallback;
  }

  if (ask && hasPassword && !newPassword) {
    newPassword = await askYesNo("Set a new password?", false, { input, output });
  }

  return { tailscale, port, newPassword };
}

/** Apply the chosen port to the variable the launcher reads for the selected mode. */
export function applyStartOptions({ tailscale, port }, env = process.env) {
  env[tailscale ? "PROMI_TAILSCALE_PORT" : "PROMI_PORT"] = String(port);
}

/** A readable launch command for status and restart hints, without secrets. */
export function startCommandLabel(command, { tailscale, port }) {
  return [`promi ${command}`, tailscale ? "--tailscale" : "--local", ...(port === DEFAULT_PORT ? [] : [`--port ${String(port)}`])].join(" ");
}

async function withQuestions(input, output, callback) {
  const lines = createInterface({ input, output, terminal: Boolean(input.isTTY) });
  try {
    return await callback(lines);
  } finally {
    lines.close();
  }
}

export function askYesNo(question, fallback, { input, output }) {
  return withQuestions(input, output, async (lines) => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const answer = (await lines.question(`${question} ${fallback ? "[Y/n]" : "[y/N]"} `)).trim().toLowerCase();
      if (!answer) return fallback;
      if (answer === "y" || answer === "yes") return true;
      if (answer === "n" || answer === "no") return false;
      output.write("Please answer y or n.\n");
    }
    return fallback;
  });
}

export function askPort(fallback, { input, output }) {
  return withQuestions(input, output, async (lines) => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const answer = (await lines.question(`Port [${String(fallback)}]: `)).trim();
      if (!answer) return fallback;
      const port = parsePort(answer);
      if (port !== undefined) return port;
      output.write("Enter a whole number from 1 to 65535.\n");
    }
    throw new Error("No valid port was entered.");
  });
}
