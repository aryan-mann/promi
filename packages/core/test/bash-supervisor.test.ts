import { afterEach, describe, expect, it } from "vitest";

import {
  BashSupervisor,
  createBashWorkerEnvironment,
} from "../src/core/bash/supervisor.js";
import type {
  BashWorkerCredentials,
  BashWorkerEvent,
  BashWorkerRunMessage,
} from "../src/core/bash/protocol.js";

const supervisors: BashSupervisor[] = [];

afterEach(async () => {
  await Promise.all(supervisors.splice(0).map((supervisor) => supervisor.close()));
});

describe("BashSupervisor", () => {
  it("passes the 600-second default and preserves explicit timeouts", async () => {
    const timeouts: Array<number | undefined> = [];
    const supervisor = createSupervisor(async (request, onEvent) => {
      timeouts.push(request.timeout);
      exit(request, onEvent);
    });
    await supervisor.execute("chat", request("default"), options());
    await supervisor.execute("chat", { ...request("explicit"), timeout: 0.125 }, options());
    expect(timeouts).toEqual([600, 0.125]);
  });

  it("rejects oversized UTF-8 credential payloads before starting a worker", async () => {
    let started = 0;
    const supervisor = createSupervisor(async (request, onEvent) => { started++; exit(request, onEvent); });
    const route: BashWorkerCredentials["routes"][number] = {
      id: "7f58a2a9-1fd7-47f7-a50b-4f3e05c883c8",
      enabled: true, sourceEnvs: ["EXAMPLE_KEY"], exposeAs: [],
      host: "staging.example.test", injection: { kind: "bearer" }, value: "界".repeat(12_000),
    };
    const credentials = { routes: [route, route] };
    expect(JSON.stringify(credentials).length).toBeLessThan(65_536);
    await expect(supervisor.execute("chat", request("oversized"), options(), credentials))
      .rejects.toThrow(/^Bash credentials exceed the 64 KiB aggregate limit$/u);
    expect(started).toBe(0);
    await expect(supervisor.execute("chat", request("valid"), options(), { routes: [route] })).resolves.toEqual({ exitCode: 0 });
    expect(started).toBe(1);
  });

  it("removes protected credentials from the trusted worker environment", () => {
    expect(createBashWorkerEnvironment(
      {
        githubToken: "real-github-secret",
        routes: [{
          id: "7f58a2a9-1fd7-47f7-a50b-4f3e05c883c8",
          enabled: true,
          sourceEnvs: ["EXAMPLE_STAGING_API_KEY", "FALLBACK_STAGING_API_KEY"],
          exposeAs: ["EXAMPLE_STAGING_API_KEY", "FALLBACK_STAGING_API_KEY"],
          host: "staging.example.test",
          injection: { kind: "bearer" },
          value: "route-secret",
        }],
      },
      {
        PATH: "/usr/bin",
        GH_TOKEN: "real-github-secret",
        GITHUB_TOKEN: "another-github-secret",
        PROMI_GITHUB_AUTHORIZATION: "legacy-secret",
        EXAMPLE_STAGING_API_KEY: "other-route-secret",
        FALLBACK_STAGING_API_KEY: "route-secret",
        UNRELATED: "preserved",
      },
    )).toEqual({
      PATH: "/usr/bin",
      PROMI_BASH_WORKER: "1",
      UNRELATED: "preserved",
    });
  });

  it("runs different chats concurrently", async () => {
    const gates = new Map<string, () => void>();
    let active = 0;
    let peak = 0;
    const supervisor = createSupervisor(async (request, onEvent) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise<void>((resolve) => gates.set(request.invocationId, resolve));
      active -= 1;
      exit(request, onEvent);
    }, 2);

    const first = supervisor.execute("chat-a", request("a"), options());
    const second = supervisor.execute("chat-b", request("b"), options());
    await tick();

    expect(peak).toBe(2);
    gates.get("a")?.();
    gates.get("b")?.();
    await expect(Promise.all([first, second])).resolves.toEqual([
      { exitCode: 0 },
      { exitCode: 0 },
    ]);
  });

  it("runs two same-chat commands concurrently while a third waits", async () => {
    const started: string[] = [];
    const gates = new Map<string, () => void>();
    const supervisor = createSupervisor(async (request, onEvent) => {
      started.push(request.invocationId);
      if (request.invocationId !== "third") {
        await new Promise<void>((resolve) => gates.set(request.invocationId, resolve));
      }
      exit(
        request,
        onEvent,
        request.invocationId === "first"
          ? 11
          : request.invocationId === "second"
            ? 22
            : 33,
      );
    }, 4);

    const first = supervisor.execute("chat-a", request("first"), options());
    const second = supervisor.execute("chat-a", request("second"), options());
    const third = supervisor.execute("chat-a", request("third"), options());
    await tick();
    expect(started).toEqual(["first", "second"]);

    gates.get("first")?.();
    await expect(first).resolves.toEqual({ exitCode: 11 });
    await expect(third).resolves.toEqual({ exitCode: 33 });
    expect(started).toEqual(["first", "second", "third"]);

    gates.get("second")?.();
    await expect(second).resolves.toEqual({ exitCode: 22 });
  });

  it("caps global workers at sixteen", async () => {
    const started: string[] = [];
    const gates = new Map<string, () => void>();
    const supervisor = createSupervisor(async (request, onEvent) => {
      started.push(request.invocationId);
      await new Promise<void>((resolve) => gates.set(request.invocationId, resolve));
      exit(request, onEvent);
    }, 32);

    const executions = Array.from({ length: 17 }, (_, index) => {
      const invocationId = `command-${index + 1}`;
      return supervisor.execute(`chat-${index + 1}`, request(invocationId), options());
    });
    await tick();
    expect(started).toHaveLength(16);
    expect(started).not.toContain("command-17");

    gates.get("command-1")?.();
    await tick();
    expect(started).toHaveLength(17);
    expect(started.at(-1)).toBe("command-17");

    for (const release of gates.values()) release();
    await expect(Promise.all(executions)).resolves.toHaveLength(17);
  });

  it("gives a waiting chat the next global slot before a busy chat", async () => {
    const started: string[] = [];
    const gates = new Map<string, () => void>();
    const supervisor = createSupervisor(async (request, onEvent) => {
      started.push(request.invocationId);
      await new Promise<void>((resolve) => gates.set(request.invocationId, resolve));
      exit(request, onEvent);
    }, 2);

    const first = supervisor.execute("chat-a", request("a-1"), options());
    const second = supervisor.execute("chat-a", request("a-2"), options());
    const third = supervisor.execute("chat-a", request("a-3"), options());
    const other = supervisor.execute("chat-b", request("b-1"), options());
    await tick();
    expect(started).toEqual(["a-1", "a-2"]);

    gates.get("a-1")?.();
    await first;
    await tick();
    expect(started).toEqual(["a-1", "a-2", "b-1"]);

    gates.get("b-1")?.();
    await other;
    await tick();
    expect(started).toEqual(["a-1", "a-2", "b-1", "a-3"]);

    gates.get("a-2")?.();
    gates.get("a-3")?.();
    await Promise.all([second, third]);
  });

  it("releases capacity after a worker error", async () => {
    const started: string[] = [];
    const supervisor = createSupervisor(async (request, onEvent) => {
      started.push(request.invocationId);
      if (request.invocationId === "failed") {
        onEvent({
          type: "error",
          invocationId: request.invocationId,
          phase: "execute",
          message: "worker failed",
        });
      } else {
        exit(request, onEvent);
      }
    }, 1);

    const failed = supervisor.execute("chat-a", request("failed"), options());
    const next = supervisor.execute("chat-b", request("next"), options());

    await expect(failed).rejects.toThrow("worker failed");
    await expect(next).resolves.toEqual({ exitCode: 0 });
    expect(started).toEqual(["failed", "next"]);
  });

  it("removes an aborted queued command without running it", async () => {
    let finishActive!: () => void;
    const started: string[] = [];
    const supervisor = createSupervisor(async (request, onEvent) => {
      started.push(request.invocationId);
      if (request.invocationId === "active") {
        await new Promise<void>((resolve) => {
          finishActive = resolve;
        });
      }
      exit(request, onEvent);
    }, 1);
    const controller = new AbortController();

    const active = supervisor.execute("chat-a", request("active"), options());
    const queued = supervisor.execute(
      "chat-b",
      request("queued"),
      options(controller.signal),
    );
    await tick();
    controller.abort();

    await expect(queued).rejects.toMatchObject({ name: "AbortError" });
    finishActive();
    await active;
    await tick();
    expect(started).toEqual(["active"]);
  });

  it("cancels one active same-chat worker without disturbing its sibling", async () => {
    const started: string[] = [];
    const gates = new Map<string, () => void>();
    const supervisor = createSupervisor(async (request, onEvent, signal) => {
      started.push(request.invocationId);
      if (request.invocationId !== "third") {
        await abortableGate(request.invocationId, gates, signal);
      }
      exit(request, onEvent);
    }, 2);
    const controller = new AbortController();

    const first = supervisor.execute("chat-a", request("first"), options());
    const second = supervisor.execute(
      "chat-a",
      request("second"),
      options(controller.signal),
    );
    const third = supervisor.execute("chat-a", request("third"), options());
    await tick();
    expect(started).toEqual(["first", "second"]);

    controller.abort(new Error("stop second"));
    await expect(second).rejects.toMatchObject({ name: "AbortError" });
    await tick();
    expect(started).toEqual(["first", "second", "third"]);
    await expect(third).resolves.toEqual({ exitCode: 0 });

    gates.get("first")?.();
    await expect(first).resolves.toEqual({ exitCode: 0 });
  });

  it("closes all active workers and rejects queued commands", async () => {
    const started: string[] = [];
    const supervisor = createSupervisor(async (request, _onEvent, signal) => {
      started.push(request.invocationId);
      await abortableGate(request.invocationId, new Map(), signal);
    }, 2);

    const first = supervisor.execute("chat-a", request("first"), options());
    const second = supervisor.execute("chat-a", request("second"), options());
    const third = supervisor.execute("chat-a", request("third"), options());
    await tick();
    expect(started).toEqual(["first", "second"]);

    const rejections = [first, second, third].map(async (execution) => {
      await expect(execution).rejects.toThrow("Bash supervisor closed");
    });
    await supervisor.close();
    await Promise.all(rejections);
    expect(started).toEqual(["first", "second"]);
  });
});

function createSupervisor(
  runner: (
    request: BashWorkerRunMessage,
    onEvent: (event: BashWorkerEvent) => void,
    signal?: AbortSignal,
  ) => Promise<void>,
  maxWorkers?: number,
): BashSupervisor {
  const supervisor = new BashSupervisor({
    inProcessRunner: runner,
    ...(maxWorkers === undefined ? {} : { maxWorkers }),
  });
  supervisors.push(supervisor);
  return supervisor;
}

function request(invocationId: string): BashWorkerRunMessage {
  return {
    type: "run",
    invocationId,
    spawn: { command: "true", cwd: "/tmp", env: {} },
  };
}

function options(signal?: AbortSignal) {
  return {
    onData: () => undefined,
    ...(signal ? { signal } : {}),
  };
}

function exit(
  request: BashWorkerRunMessage,
  onEvent: (event: BashWorkerEvent) => void,
  exitCode = 0,
): void {
  onEvent({ type: "exit", invocationId: request.invocationId, exitCode });
}

async function abortableGate(
  invocationId: string,
  gates: Map<string, () => void>,
  signal?: AbortSignal,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    gates.set(invocationId, resolve);
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

async function tick(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}
