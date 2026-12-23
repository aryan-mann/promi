import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  bashDeadline,
  DEFAULT_BASH_TIMEOUT_SECONDS,
  MAX_BASH_CREDENTIAL_BYTES,
  stopBashGroup,
  type NativeBashOperations as BashOperations,
} from "./local.js";

import {
  bashWorkerMessageSchema,
  type BashWorkerCredentials,
  type BashWorkerEvent,
  type BashWorkerRunMessage,
} from "./protocol.js";

const MAX_GLOBAL_WORKERS = 16;
const MAX_SESSION_WORKERS = 2;

type BashExecOptions = Parameters<BashOperations["exec"]>[2];
type BashExecResult = Awaited<ReturnType<BashOperations["exec"]>>;
type InProcessRunner = (
  request: BashWorkerRunMessage,
  onEvent: (event: BashWorkerEvent) => void,
  signal?: AbortSignal,
  credentials?: BashWorkerCredentials,
) => Promise<void>;

interface QueueItem {
  sessionId: string;
  request: BashWorkerRunMessage;
  options: BashExecOptions;
  credentials: BashWorkerCredentials;
  credentialPayload: string;
  resolve: (result: BashExecResult) => void;
  reject: (error: Error) => void;
  onAbort: () => void;
  settled: boolean;
}

interface ActiveWorker {
  item: QueueItem;
  child?: ChildProcess;
  controller?: AbortController;
  result?: BashExecResult;
  failure?: Error;
  cancelDeadline?: () => void;
  closed?: boolean;
  stopping?: boolean;
  stopped?: boolean;
  done: Promise<void>;
  finishDone: () => void;
}

/** Fairly schedule isolated one-shot Bash workers without sharing process-global sandboxes. */
export class BashSupervisor {
  private readonly queues = new Map<string, QueueItem[]>();
  private readonly readySessions: string[] = [];
  private readonly active = new Map<QueueItem, ActiveWorker>();
  private readonly activeBySession = new Map<string, number>();
  private readonly workerEntry: string;
  private readonly maxWorkers: number;
  private readonly inProcessRunner: InProcessRunner | undefined;
  private closed = false;

  constructor(options: {
    workerEntry?: string;
    maxWorkers?: number;
    inProcessRunner?: InProcessRunner;
  } = {}) {
    this.workerEntry =
      options.workerEntry ??
      fileURLToPath(new URL(/* @vite-ignore */ "./bash-worker.mjs", import.meta.url));
    this.maxWorkers = Math.min(
      options.maxWorkers ?? MAX_GLOBAL_WORKERS,
      MAX_GLOBAL_WORKERS,
    );
    this.inProcessRunner = options.inProcessRunner;
  }

  execute(
    sessionId: string,
    request: BashWorkerRunMessage,
    options: BashExecOptions,
    credentials: BashWorkerCredentials = { routes: [] },
  ): Promise<BashExecResult> {
    if (this.closed) return Promise.reject(new Error("Bash supervisor is closed"));
    if (options.signal?.aborted) return Promise.reject(abortError(options.signal));
    const timeout = request.timeout ?? options.timeout ?? DEFAULT_BASH_TIMEOUT_SECONDS;
    if (!Number.isFinite(timeout) || timeout <= 0) {
      return Promise.reject(new Error("Bash timeout must be a positive number of seconds"));
    }
    let credentialPayload: string;
    try { credentialPayload = JSON.stringify(credentials); }
    catch { return Promise.reject(new Error("Bash credentials could not be encoded")); }
    if (Buffer.byteLength(credentialPayload) > MAX_BASH_CREDENTIAL_BYTES) {
      return Promise.reject(new Error("Bash credentials exceed the 64 KiB aggregate limit"));
    }

    return new Promise<BashExecResult>((resolve, reject) => {
      const item: QueueItem = {
        sessionId,
        request: { ...request, timeout },
        options,
        credentials,
        credentialPayload,
        resolve,
        reject,
        settled: false,
        onAbort: () => this.cancel(item, abortError(options.signal)),
      };
      const queue = this.queues.get(sessionId) ?? [];
      queue.push(item);
      this.queues.set(sessionId, queue);
      options.signal?.addEventListener("abort", item.onAbort, { once: true });
      if (this.activeCount(sessionId) < MAX_SESSION_WORKERS) {
        this.markReady(sessionId);
      }
      this.schedule();
    });
  }

  /** Stop every queued and running command, e.g. when folder access or credentials change, so no
   * command straddles two policies. New commands are accepted afterwards. */
  abortAll(reason = "Stopped because folder access or sandbox settings changed"): void {
    const error = new Error(reason);
    for (const queue of [...this.queues.values()]) for (const item of [...queue]) this.cancel(item, error);
    for (const worker of [...this.active.values()]) this.cancel(worker.item, error);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const queue of this.queues.values()) {
      for (const item of [...queue]) this.cancel(item, new Error("Bash supervisor closed"));
    }
    const activeWorkers = [...this.active.values()];
    for (const worker of activeWorkers) {
      this.cancel(worker.item, new Error("Bash supervisor closed"));
    }
    await Promise.all(activeWorkers.map((worker) => worker.done));
  }

  private schedule(): void {
    if (this.closed) return;
    while (this.active.size < this.maxWorkers) {
      const sessionId = this.readySessions.shift();
      if (!sessionId) return;
      if (this.activeCount(sessionId) >= MAX_SESSION_WORKERS) continue;
      const queue = this.queues.get(sessionId);
      if (!queue) continue;
      const item = queue.shift();
      if (!item) {
        this.queues.delete(sessionId);
        continue;
      }
      if (queue.length === 0) this.queues.delete(sessionId);
      this.start(item);
      if (
        queue.length > 0 &&
        this.activeCount(sessionId) < MAX_SESSION_WORKERS
      ) {
        this.markReady(sessionId);
      }
    }
  }

  private start(item: QueueItem): void {
    let finishDone!: () => void;
    const done = new Promise<void>((resolve) => {
      finishDone = resolve;
    });
    const worker: ActiveWorker = { item, done, finishDone };
    this.active.set(item, worker);
    this.activeBySession.set(item.sessionId, this.activeCount(item.sessionId) + 1);
    worker.cancelDeadline = bashDeadline(item.request.timeout ?? DEFAULT_BASH_TIMEOUT_SECONDS, () => {
      this.fail(worker, new Error("Bash command timed out"));
    });

    if (this.inProcessRunner) {
      const controller = new AbortController();
      worker.controller = controller;
      void this.inProcessRunner(
        item.request,
        (event) => this.handleEvent(worker, event),
        controller.signal,
        item.credentials,
      ).then(
        () => this.workerClosed(worker),
        (error: unknown) => {
          worker.failure ??= asError(error);
          this.workerClosed(worker);
        },
      );
      return;
    }

    let child: ChildProcess;
    try {
      child = spawn(process.execPath, [this.workerEntry], {
        cwd: item.request.spawn.cwd,
        env: createBashWorkerEnvironment(item.credentials),
        detached: process.platform !== "win32",
        stdio: ["ignore", "ignore", "ignore", "ipc", "pipe"],
      });
    } catch {
      worker.failure = new Error("Bash worker could not start in the chat's working directory");
      this.workerClosed(worker);
      return;
    }
    worker.child = child;
    child.on("message", (message: unknown) => {
      const parsed = bashWorkerMessageSchema.safeParse(message);
      if (!parsed.success || parsed.data.type === "run") {
        this.fail(worker, new Error("Bash worker sent an invalid message"));
        return;
      }
      this.handleEvent(worker, parsed.data);
    });
    child.once("error", () => {
      this.fail(worker, new Error("Bash worker could not start in the chat's working directory"));
    });
    child.once("spawn", () => {
      if (worker.failure) return;
      const credentialPipe = child.stdio[4];
      if (credentialPipe && "end" in credentialPipe) {
        credentialPipe.on("error", () => {
          // The worker's close/error handlers report failure without exposing pipe diagnostics.
        });
        credentialPipe.end(item.credentialPayload);
      }
      child.send(item.request, (error) => {
        if (error) this.fail(worker, new Error("Bash worker could not receive the request"));
      });
    });
    child.once("close", () => this.workerClosed(worker));
  }

  private handleEvent(worker: ActiveWorker, event: BashWorkerEvent): void {
    if (worker.failure || worker.item.settled) return;
    if (event.invocationId !== worker.item.request.invocationId) {
      this.fail(worker, new Error("Bash worker response used the wrong invocation ID"));
      return;
    }
    if (event.type === "data") {
      if (!worker.item.settled) {
        try {
          worker.item.options.onData(Buffer.from(event.dataBase64, "base64"));
        } catch (error) {
          this.fail(worker, asError(error));
        }
      }
      return;
    }
    if (event.type === "exit") {
      worker.result = { exitCode: event.exitCode };
      return;
    }
    this.fail(worker, new Error(`Bash worker ${event.phase} failed: ${event.message}`));
  }

  private cancel(item: QueueItem, error: Error): void {
    if (item.settled) return;
    const worker = this.active.get(item);
    if (worker) {
      this.fail(worker, error);
      return;
    }
    item.settled = true;
    item.options.signal?.removeEventListener("abort", item.onAbort);
    item.reject(error);

    const queue = this.queues.get(item.sessionId);
    if (!queue) return;
    const index = queue.indexOf(item);
    if (index >= 0) queue.splice(index, 1);
    if (queue.length === 0) {
      this.queues.delete(item.sessionId);
      this.removeReady(item.sessionId);
    }
  }

  private fail(worker: ActiveWorker, error: Error): void {
    worker.failure ??= error;
    worker.cancelDeadline?.();
    worker.controller?.abort(new Error("Bash worker stopped"));
    const child = worker.child;
    if (!child?.pid || worker.stopping) return;
    if (process.platform === "win32") {
      try { child.kill(); } catch { /* already stopped */ }
      return;
    }
    worker.stopping = true;
    stopBashGroup(child.pid, () => {
      worker.stopped = true;
      this.finalize(worker);
    });
  }

  private workerClosed(worker: ActiveWorker): void {
    worker.closed = true;
    if (!worker.result && !worker.failure) this.fail(worker, new Error("Bash worker exited without a result"));
    this.finalize(worker);
  }

  private finalize(worker: ActiveWorker): void {
    if (this.active.get(worker.item) !== worker || !worker.closed) return;
    // A worker exiting on TERM is not evidence that TERM-ignoring children exited.
    if (worker.stopping && !worker.stopped) return;
    this.active.delete(worker.item);
    const sessionId = worker.item.sessionId;
    const remainingActive = this.activeCount(sessionId) - 1;
    if (remainingActive === 0) this.activeBySession.delete(sessionId);
    else this.activeBySession.set(sessionId, remainingActive);
    worker.cancelDeadline?.();
    worker.item.options.signal?.removeEventListener("abort", worker.item.onAbort);

    if (!worker.item.settled) {
      worker.item.settled = true;
      if (worker.failure) worker.item.reject(worker.failure);
      else if (worker.result) worker.item.resolve(worker.result);
      else worker.item.reject(new Error("Bash worker exited without a result"));
    }

    worker.finishDone();
    if (
      this.queues.has(sessionId) &&
      this.activeCount(sessionId) < MAX_SESSION_WORKERS
    ) {
      this.markReady(sessionId);
    }
    this.schedule();
  }

  private activeCount(sessionId: string): number {
    return this.activeBySession.get(sessionId) ?? 0;
  }

  private markReady(sessionId: string): void {
    if (!this.readySessions.includes(sessionId)) this.readySessions.push(sessionId);
  }

  private removeReady(sessionId: string): void {
    let index = this.readySessions.indexOf(sessionId);
    while (index >= 0) {
      this.readySessions.splice(index, 1);
      index = this.readySessions.indexOf(sessionId);
    }
  }
}

export function createBashWorkerEnvironment(
  credentials: BashWorkerCredentials,
  source: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = { ...source, PROMI_BASH_WORKER: "1" };
  delete environment.GH_TOKEN;
  delete environment.GITHUB_TOKEN;
  delete environment.PROMI_GITHUB_AUTHORIZATION;
  for (const route of credentials.routes) {
    for (const name of [...route.sourceEnvs, ...route.exposeAs]) delete environment[name];
  }
  return environment;
}

function abortError(signal: AbortSignal | undefined): Error {
  const reason = signal?.reason;
  const error = new Error(reason instanceof Error ? reason.message : "aborted", {
    ...(reason === undefined ? {} : { cause: reason }),
  });
  error.name = "AbortError";
  return error;
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
