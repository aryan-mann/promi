import { spawn } from "node:child_process";

export const DEFAULT_BASH_TIMEOUT_SECONDS = 600;
export const MAX_BASH_CREDENTIAL_BYTES = 64 * 1024;
const MAX_TIMER_MS = 2 ** 31 - 1;
const GROUP_GRACE_MS = 1_000;

/** Use a monotonic deadline; Node clamps an oversized single timer to 1 ms. */
export function bashDeadline(seconds: number, expired: () => void): () => void {
  const end = performance.now() + seconds * 1_000;
  let timer: ReturnType<typeof setTimeout>;
  const check = () => {
    const remaining = end - performance.now();
    if (remaining <= 0) expired();
    else timer = setTimeout(check, Math.min(MAX_TIMER_MS, Math.ceil(remaining)));
  };
  timer = setTimeout(check, Math.min(MAX_TIMER_MS, Math.ceil(seconds * 1_000)));
  return () => clearTimeout(timer);
}

/** A missing group is already stopped. Permission errors must never crash the owner. */
export function signalBashGroup(pid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(-pid, signal);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Start escalation independently of the group leader's exit or stdio closure. */
export function stopBashGroup(pid: number, stopped: () => void): void {
  if (!signalBashGroup(pid, "SIGTERM")) {
    stopped();
    return;
  }
  setTimeout(() => {
    signalBashGroup(pid, "SIGKILL");
    stopped();
  }, GROUP_GRACE_MS);
}

export interface NativeBashOperations {
  exec(command: string, cwd: string, options: {
    onData(data: Buffer): void;
    signal?: AbortSignal;
    timeout?: number;
    env?: NodeJS.ProcessEnv;
  }): Promise<{ exitCode: number | null }>;
}

/** Execution primitive only. Sandbox wrapping and credential routing remain in bash-worker;
 * the supervisor still owns fairness, one-shot workers, IPC loss and worker settlement. */
export function createLocalBashOperations(inWorkerGroup = false): NativeBashOperations {
  return { exec(command, cwd, options) {
    if (process.platform === "win32") return Promise.reject(new Error("Native Bash is unavailable on this platform"));
    options.signal?.throwIfAborted();
    const timeout = options.timeout ?? DEFAULT_BASH_TIMEOUT_SECONDS;
    if (!Number.isFinite(timeout) || timeout <= 0) return Promise.reject(new Error("Bash timeout must be a positive number of seconds"));
    return new Promise((resolve, reject) => {
      // Never inherit ambient credentials or invoke a login/profile shell here.
      const child = spawn("/bin/bash", ["-c", command], { cwd, env: options.env ?? {}, detached: !inWorkerGroup, stdio: ["ignore", "pipe", "pipe"] });
      let failure: Error | undefined;
      let closed = false, stopping = false, stopped = false;
      let exitCode: number | null = null;
      const finish = () => {
        if (!closed || (stopping && !stopped)) return;
        cancelDeadline?.();
        options.signal?.removeEventListener("abort", abort);
        if (failure) reject(failure); else resolve({ exitCode });
      };
      const fail = (message: string) => {
        if (failure) return;
        failure = new Error(message);
        // The supervisor (or the worker after IPC loss) cleans up the inherited group.
        if (!inWorkerGroup && child.pid) {
          stopping = true;
          stopBashGroup(child.pid, () => { stopped = true; finish(); });
        }
      };
      const abort = () => fail("Bash command aborted");
      const data = (bytes: Buffer) => {
        if (!failure) try { options.onData(bytes); } catch { fail("Bash output delivery failed"); }
      };
      const cancelDeadline = inWorkerGroup ? undefined : bashDeadline(timeout, () => fail("Bash command timed out"));
      child.stdout.on("data", data); child.stderr.on("data", data);
      child.once("error", () => fail("Bash command could not start"));
      child.once("close", code => {
        closed = true; exitCode = code; finish();
      });
      options.signal?.addEventListener("abort", abort, { once: true });
      if (options.signal?.aborted) abort();
    });
  } };
}
