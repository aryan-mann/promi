import { afterEach, describe, expect, it, vi } from "vitest";
import { SandboxManager } from "@anthropic-ai/sandbox-runtime";
import { runBashWorker } from "../src/core/bash/worker.js";
import type { BashWorkerEvent, BashWorkerRunMessage } from "../src/core/bash/protocol.js";

const exec = vi.hoisted(() => vi.fn(async () => ({ exitCode: 0 })));
vi.mock("../src/core/bash/local.js", () => ({ createLocalBashOperations: () => ({ exec }) }));

const request: BashWorkerRunMessage = {
  type: "run", invocationId: "safety-fixture",
  spawn: { command: "fixture-command", cwd: "/tmp", env: { HOME: "/tmp/fixture-home" } },
  sandbox: {
    network: { allowedDomains: [], deniedDomains: [] },
    filesystem: { allowRead: ["/tmp"], allowWrite: ["/tmp"], denyRead: [], denyWrite: [] },
  },
};

afterEach(() => { vi.restoreAllMocks(); exec.mockClear(); });

describe("Bash worker fail-closed boundary (deterministic unit)", () => {
  it.each(["unsupported", "initialize", "wrap"])("never executes after %s failure", async (failure) => {
    vi.spyOn(SandboxManager, "isSupportedPlatform").mockReturnValue(failure !== "unsupported");
    const initialize = vi.spyOn(SandboxManager, "initialize").mockImplementation(async () => {
      if (failure === "initialize") throw new Error("fixture dependency failure");
    });
    vi.spyOn(SandboxManager, "wrapWithSandbox").mockRejectedValue(new Error("fixture wrapper failure"));
    vi.spyOn(SandboxManager, "reset").mockResolvedValue();
    const events: BashWorkerEvent[] = [];
    await runBashWorker(request, (event) => events.push(event), undefined, { routes: [] });
    expect(exec).not.toHaveBeenCalled();
    expect(events).toEqual([expect.objectContaining({
      type: "error", phase: failure === "wrap" ? "wrap" : "initialize",
      message: expect.stringContaining("no unprotected fallback"),
    })]);
    if (failure === "unsupported") expect(initialize).not.toHaveBeenCalled();
  });

  it("executes only the wrapped command on a supported initialized sandbox", async () => {
    vi.spyOn(SandboxManager, "isSupportedPlatform").mockReturnValue(true);
    vi.spyOn(SandboxManager, "initialize").mockResolvedValue();
    vi.spyOn(SandboxManager, "wrapWithSandbox").mockResolvedValue("protected-fixture-command");
    vi.spyOn(SandboxManager, "reset").mockResolvedValue();
    const events: BashWorkerEvent[] = [];
    await runBashWorker(request, (event) => events.push(event), undefined, { routes: [] });
    expect(exec).toHaveBeenCalledWith("protected-fixture-command", "/tmp", expect.objectContaining({ env: request.spawn.env }));
    expect(events).toEqual([{ type: "exit", invocationId: request.invocationId, exitCode: 0 }]);
  });

  it("retains explicitly requested unprotected execution without pretending it was sandboxed", async () => {
    const initialize = vi.spyOn(SandboxManager, "initialize");
    await runBashWorker({ ...request, sandbox: undefined }, () => {}, undefined, { routes: [] });
    expect(initialize).not.toHaveBeenCalled();
    expect(exec).toHaveBeenCalledWith("fixture-command", "/tmp", expect.anything());
  });
});
