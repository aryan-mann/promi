import { afterEach, describe, expect, it, vi } from "vitest";
import { cancelLifecycle, confirmLifecycle, fetchLifecycleStatus, prepareLifecycle } from "./lifecycle.js";

const status = { supported: true, generation: "build-1", rollbackAvailable: false, job: null, applicationState: "running", availableActions: ["restart", "rebuild"], recoveryRequired: false };
afterEach(() => vi.unstubAllGlobals());

describe("browser host lifecycle client", () => {
  it("reads host status without a core connection or bearer, with bounded same-origin requests", async () => {
    const fetch = vi.fn(async () => Response.json(status));
    vi.stubGlobal("fetch", fetch);
    expect(await fetchLifecycleStatus()).toEqual(status);
    expect(fetch).toHaveBeenCalledWith("/__supervisor/api/status?details=1", expect.objectContaining({
      method: "GET", credentials: "same-origin", mode: "same-origin", redirect: "error",
      cache: "no-store", headers: { "Content-Type": "application/json" }, signal: expect.any(AbortSignal),
    }));
  });

  it("prepares without confirming or executing an action", async () => {
    const input = { action: "rebuild", expectedGeneration: "build-1" } as const;
    const prepared = { ...input, confirmation: "nonce" };
    const fetch = vi.fn(async () => Response.json(prepared));
    vi.stubGlobal("fetch", fetch);
    expect(await prepareLifecycle(input)).toEqual(prepared);
    expect(fetch).toHaveBeenCalledExactlyOnceWith("/__supervisor/api/prepare", expect.objectContaining({
      method: "POST", body: JSON.stringify(input),
    }));
  });

  it("rejects a prepared action that differs from the user's generation-bound choice", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      action: "rollback", expectedGeneration: "build-2", confirmation: "nonce",
    })));
    await expect(prepareLifecycle({ action: "rebuild", expectedGeneration: "build-1" })).rejects.toThrow("prepared action changed");
  });

  it("sends explicit confirmation identity and cancellation job identity", async () => {
    const fetch = vi.fn(async () => Response.json(status));
    vi.stubGlobal("fetch", fetch);
    await confirmLifecycle({ confirmation: "nonce", requestId: "request-1" });
    await cancelLifecycle({ jobId: "job-1" });
    expect(fetch).toHaveBeenNthCalledWith(1, "/__supervisor/api/confirm", expect.objectContaining({
      method: "POST", body: JSON.stringify({ confirmation: "nonce", requestId: "request-1" }),
    }));
    expect(fetch).toHaveBeenNthCalledWith(2, "/__supervisor/api/cancel", expect.objectContaining({
      method: "POST", body: JSON.stringify({ jobId: "job-1" }),
    }));
  });

  it("never retries an uncertain confirmation", async () => {
    const fetch = vi.fn(async () => { throw new Error("disconnected"); });
    vi.stubGlobal("fetch", fetch);
    await expect(confirmLifecycle({ confirmation: "nonce", requestId: "request-1" })).rejects.toThrow("disconnected");
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("rejects unauthenticated and malformed status rather than fabricating availability", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ ...status, generation: 42 }));
    vi.stubGlobal("fetch", fetch);
    await expect(fetchLifecycleStatus()).rejects.toThrow("401");
    await expect(fetchLifecycleStatus()).rejects.toThrow();
  });
});
