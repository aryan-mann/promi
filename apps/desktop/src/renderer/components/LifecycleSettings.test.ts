// @vitest-environment happy-dom
import type { LifecyclePhase, SupervisorStatus } from "@promi/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { coreConnectionKey } from "../app-state-query.js";
import { LifecycleSettings } from "./LifecycleSettings.js";

const logs = ["Compiling local changes with the candidate’s installed dependencies.", "Details <one>\n  continued"];
function status(phase: LifecyclePhase): SupervisorStatus {
  const time = new Date().toISOString();
  return {
    supported: true, generation: "active", rollbackAvailable: false, applicationState: "running",
    availableActions: [], recoveryRequired: false,
    job: { id: "update-1", action: "rebuild", phase, createdAt: time, updatedAt: time, logs },
  };
}

let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
let client: QueryClient;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  client = new QueryClient();
  client.setQueryDefaults(coreConnectionKey, { enabled: false });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  host.remove();
  vi.unstubAllGlobals();
});

const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const control = () => host.querySelector<HTMLButtonElement>(".maintenance-job-status button");
const phase = () => host.querySelector(".maintenance-phase")?.textContent;
async function render() {
  await act(async () => root.render(createElement(QueryClientProvider, { client },
    createElement(LifecycleSettings, { onReloaded: vi.fn() }))));
  await act(flush);
}
async function refresh() {
  await act(async () => { await client.invalidateQueries({ queryKey: ["host", "lifecycle"] }); await flush(); });
}

it("cancels the displayed job once, shows pending and confirmed cancellation, then retires the control", async () => {
  let respond: (response: Response) => void = () => { throw new Error("Missing callback"); };
  const pending = new Promise<Response>((resolve) => { respond = resolve; });
  const cancel = vi.fn((_init: RequestInit) => pending);
  let current = status("building");
  vi.stubGlobal("fetch", (url: string, init: RequestInit) =>
    url.endsWith("/cancel") ? cancel(init) : Promise.resolve(Response.json(current)));
  await render();
  expect(phase()).toBe("Building update");
  expect(host.querySelector(".maintenance-logs")?.textContent).toBe(logs.join("\n"));
  expect(control()?.getAttribute("aria-label")).toBe("Cancel update");
  expect(control()?.textContent).toBe("");
  await act(async () => { control()?.click(); await flush(); });
  expect(phase()).toBe("Cancelling…");
  expect(control()?.disabled).toBe(true);
  control()?.click();
  expect(cancel).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    method: "POST", body: JSON.stringify({ jobId: "update-1" }),
  }));
  current = status("cancelling");
  await act(async () => { respond(Response.json(current)); await flush(); });
  expect(control()?.disabled).toBe(true);
  current = status("cancelled");
  await refresh();
  expect(phase()).toBe("Cancelled");
  expect(control()).toBeNull();
});

it("respects stale status, the drain deadline and the transition beyond cancellation", async () => {
  let current = status("installing");
  let offline = false;
  vi.stubGlobal("fetch", async () => offline ? new Response(null, { status: 503 }) : Response.json(current));
  await render();
  expect(control()?.disabled).toBe(false);
  offline = true;
  await refresh();
  expect(control()?.disabled).toBe(true);
  offline = false;
  current = { ...status("draining"), drainDeadline: Date.now() + 30_000 };
  await refresh();
  expect(phase()).toMatch(/Wrapping up · \d+s left/);
  expect(control()?.disabled).toBe(false);
  expect(host.querySelector('[aria-label="Stop work now"]')).toBeTruthy();
  for (const next of ["stopping", "starting", "publishing", "failed", "succeeded"] as const) {
    current = status(next);
    await refresh();
    expect(host.querySelector(".maintenance-job button")).toBeNull();
  }
});

it("keeps a rejected cancellation retryable while the same job is still building", async () => {
  const current = status("building");
  vi.stubGlobal("fetch", async (url: string) => url.endsWith("/cancel")
    ? new Response(null, { status: 409 }) : Response.json(current));
  await render();
  await act(async () => { control()?.click(); await flush(); });
  await act(flush);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("409");
  expect(phase()).toBe("Building update");
  expect(control()?.disabled).toBe(false);
});
