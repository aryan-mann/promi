import { randomUUID } from "node:crypto";
import { resolveApplySeccompPath } from "../bash/sandbox.js";
import type { BashSupervisor } from "../bash/supervisor.js";

const MAX_OUTPUT_BYTES = 8_192;
// On merged-/usr Linux the ELF loader under /lib64 needs its target visible in the sandbox.
const SYSTEM_READ = ["/bin", "/usr/bin", "/usr/lib", "/usr/lib64", "/lib", "/lib64", "/System", "/Library/Developer/CommandLineTools", "/dev/null",
  "/etc/ssl", "/etc/resolv.conf", "/etc/hosts", "/private/etc/ssl", "/private/etc/resolv.conf"];
const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
const reject = (): never => { throw new Error("Use one literal observation command from the supported Bash checks."); };

export function observationHost(url: URL): string | undefined {
  return url.protocol === "https:" && !url.username && !url.password && !url.port &&
    /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(url.hostname) && !/\.(?:localhost|local|internal|test)$/i.test(url.hostname) ? url.hostname : undefined;
}

/** Parse literal words, then reconstruct one audited invocation. No shell operators, substitutions,
 * executable lookup, option injection, assignments, shell files, or command chains. */
export function untilObservation(command: string, path: (value: string) => string, hosts: readonly string[]) {
  if (command.length > 2048 || /[\x00-\x1F\x7F`$|&;<>\\]/.test(command)) return reject();
  const words = command.trim().match(/"[^"]*"|'[^']*'|[^\s'"]+/g) ?? [];
  if (words.join(" ") !== command.trim().replace(/ +(?=(?:[^"']|"[^"]*"|'[^']*')*$)/g, " ")) return reject();
  const [name, ...args] = words.map(word => word.replace(/^(["'])(.*)\1$/, "$2"));
  let argv: string[];
  let host: string | undefined;
  if (name === "test" && args.length === 2 && ["-e", "-f", "-d", "-s"].includes(args[0]!)) {
    argv = ["test", args[0]!, path(args[1]!)];
  } else if (name === "ls" && args.length <= 1) {
    argv = ["/bin/ls", "--", path(args[0] ?? ".")];
  } else if (name === "grep" && (args[0] === "-F" || args[0] === "-Fq") && args.length === 3) {
    argv = ["/usr/bin/grep", args[0], "--", args[1]!, path(args[2]!)];
  } else if (name === "git" && args.length === 1 && (args[0] === "status" || args[0] === "log")) {
    argv = ["/usr/bin/git", "--no-pager", "--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "maintenance.auto=false",
      ...(args[0] === "status" ? ["status", "--porcelain", "--ignore-submodules=all"] : ["log", "-n", "10", "--oneline", "--no-show-signature"])];
  } else if (name === "curl" && args.length === 1) {
    const target = new URL(args[0]!);
    host = observationHost(target);
    if (!host || !hosts.includes(host)) return reject();
    argv = ["/usr/bin/curl", "-q", "--fail", "--silent", "--show-error", "--proto", "=https", "--max-time", "6", "--max-filesize", String(MAX_OUTPUT_BYTES), "--", target.href];
  } else return reject();
  return { command: argv.map(quote).join(" "), host };
}

export async function runUntilBash(options: {
  supervisor: BashSupervisor; chat: string; cwd: string; readRoots: readonly string[]; observation: ReturnType<typeof untilObservation>;
  signal: AbortSignal; redact(text: string): string;
}) {
  const { observation, signal } = options;
  const applyPath = resolveApplySeccompPath();
  const limit = new AbortController();
  const chunks: Buffer[] = [];
  let bytes = 0;
  const result = await options.supervisor.execute(options.chat, {
    type: "run", invocationId: randomUUID(), timeout: 8, restrictNetwork: true,
    spawn: { command: observation.command, cwd: options.cwd, env: {
      PATH: "/usr/bin:/bin", HOME: "/nonexistent", LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0",
    } },
    sandbox: {
      filesystem: {
        denyRead: ["/"],
        allowRead: [...options.readRoots, ...SYSTEM_READ, ...(applyPath ? [{ path: applyPath, literal: true as const }] : [])],
        denyWrite: ["/"], allowWrite: [], allowGitConfig: false,
      },
      ...(applyPath ? { seccomp: { applyPath } } : {}),
      network: { allowedDomains: observation.host ? [observation.host] : [], deniedDomains: [], allowLocalBinding: false, allowAllUnixSockets: false },
      allowAppleEvents: false,
    },
  }, {
    signal: AbortSignal.any([signal, limit.signal]),
    onData(data) {
      bytes += data.byteLength;
      if (bytes > MAX_OUTPUT_BYTES) { limit.abort(); return; }
      chunks.push(data);
    },
  });
  signal.throwIfAborted();
  limit.signal.throwIfAborted();
  if (result.exitCode === null) return reject();
  const output = options.redact(Buffer.concat(chunks).toString("utf8"));
  if (Buffer.byteLength(output, "utf8") > MAX_OUTPUT_BYTES) return reject();
  return { output, exitCode: result.exitCode };
}
