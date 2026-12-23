import { spawn, type ChildProcess } from "node:child_process";
import { StringDecoder } from "node:string_decoder";

import { coreConnectionSchema, type CoreConnection } from "@promi/protocol";
import { z } from "zod";

const readySchema = coreConnectionSchema.extend({ type: z.literal("promi-core-ready") });
const STARTUP_TIMEOUT_MS = 30_000;
const SHUTDOWN_TIMEOUT_MS = 5_000;

export interface CoreSupervisorOptions {
  entry: string;
  env: Record<string, string>;
  onLog(line: string): void;
  onUnexpectedExit(): void;
  /** Test seam; production uses the bounded defaults above. */
  startupTimeoutMs?: number;
  shutdownTimeoutMs?: number;
}

/**
 * Owns the standalone core process without knowing anything about Pi sessions.
 *
 * Stdout is protocol, not logging: only the readiness JSON is consumed, so its
 * bearer token is never copied into Electron's logs.
 */
export class CoreSupervisor {
  private child: ChildProcess | undefined;
  private stopping = false;
  private connectionValue: CoreConnection | undefined;

  constructor(private readonly options: CoreSupervisorOptions) {}

  get connection(): CoreConnection | undefined {
    return this.connectionValue;
  }

  start(): Promise<CoreConnection> {
    if (this.child) throw new Error("Promi core is already running");
    this.stopping = false;
    const child = spawn(process.execPath, [this.options.entry], {
      env: { ...this.options.env, ELECTRON_RUN_AS_NODE: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.child = child;

    return new Promise<CoreConnection>((resolve, reject) => {
      let startupTimedOut = false;
      const timeout = setTimeout(() => {
        startupTimedOut = true;
        void terminateChild(
          child,
          this.options.shutdownTimeoutMs ?? SHUTDOWN_TIMEOUT_MS,
        ).then(() => {
          fail(new Error("Promi core did not become ready within 30 seconds"));
        });
      }, this.options.startupTimeoutMs ?? STARTUP_TIMEOUT_MS);
      const decoder = new StringDecoder("utf8");
      let buffered = "";
      let settled = false;

      const fail = (error: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        reject(error);
      };

      child.stdout.on("data", (chunk: Buffer) => {
        buffered += decoder.write(chunk);
        let newline = buffered.indexOf("\n");
        while (newline >= 0) {
          const line = buffered.slice(0, newline).trim();
          buffered = buffered.slice(newline + 1);
          if (line) {
            try {
              const parsed = readySchema.safeParse(JSON.parse(line));
              if (parsed.success && !settled) {
                settled = true;
                clearTimeout(timeout);
                const { type: _type, ...connection } = parsed.data;
                this.connectionValue = connection;
                resolve(connection);
              }
            } catch {
              this.options.onLog(`[core] ${line}`);
            }
          }
          newline = buffered.indexOf("\n");
        }
      });
      child.stderr.on("data", (chunk: Buffer) => {
        for (const line of chunk.toString("utf8").split("\n")) {
          if (line.trim()) this.options.onLog(`[core] ${line.trim()}`);
        }
      });
      child.once("error", fail);
      child.once("exit", (code, signal) => {
        this.child = undefined;
        this.connectionValue = undefined;
        if (!settled) {
          if (!startupTimedOut) {
            fail(new Error(`Promi core exited before readiness (code ${String(code)}, signal ${String(signal)})`));
          }
        } else if (!this.stopping) {
          this.options.onLog(`Promi core exited unexpectedly (code ${String(code)}, signal ${String(signal)})`);
          this.options.onUnexpectedExit();
        }
      });
    });
  }

  async stop(): Promise<void> {
    const child = this.child;
    if (!child) return;
    this.stopping = true;
    this.connectionValue = undefined;
    await terminateChild(child, this.options.shutdownTimeoutMs ?? SHUTDOWN_TIMEOUT_MS);
    this.child = undefined;
  }
}

/**
 * End a supervised child even when it ignores the normal termination signal.
 *
 * Startup timeout and app shutdown share this path so a failed launch cannot leave an orphan that
 * blocks the next supervisor attempt.
 */
function terminateChild(child: ChildProcess, shutdownTimeoutMs: number): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, shutdownTimeoutMs);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill("SIGTERM");
  });
}
