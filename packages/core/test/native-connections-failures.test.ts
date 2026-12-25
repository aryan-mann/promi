import { createAppPaths } from "@promi/config";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { NativeConnections, type NativeConnectionsOptions } from "../src/core/system/mcp/connections.js";
import { nativeMcpStatus } from "../src/core/system/mcp/connections-state.js";
import { PluginIdleWindowTimeout } from "../src/core/system/product-tools/platform-publication.js";

// No host discovery, credentials, transport or service process.
vi.mock("pi-mcp-adapter/config", () => ({
  getConfigDiscoveryPaths: () => [], getMcpDiscoverySummary: () => ({ imports: [], hostConfigs: [] }),
  loadMcpConfigWithSources: () => ({ projectServers: new Map(), config: { settings: { elicitation: false },
    mcpServers: { first: {}, second: {}, third: { exposeResources: false } } } }),
}));
vi.mock("../src/core/system/mcp/adapter.js", () => ({ loadAdapter: async () => ({
  getAuthStorageOptions() {}, captureOAuthAuthority: () => () => {}, UiResourceHandler: class {},
  flow: { createOAuthRuntime() {}, shutdownOAuth() {}, supportsOAuth: () => false },
  McpServerManager: class {
    setOAuthRuntime() {} setAuthStorageOptions() {} setRuntimeSignal() {} setDefaultRequestTimeoutMs() {}
    setMetadataListChangedListener() {} setConnectionReplacedListener() {} async close() {} async closeAll() {}
    async connect(name: string) {
      if (name === "second") throw new Error("private adapter detail");
      return { status: "connected", tools: [], resources: [], prompts: [] };
    }
  },
}) }));

it("keeps concurrent failure stages separate without echoing adapter, host or publication errors", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "connection-errors-")));
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  let calls = 0;
  const subject = new NativeConnections({
    paths: createAppPaths({ home, env: {} }), runtime: { pluginBindings: () => ({}) },
    slots: { selected: () => false, signal: () => new AbortController().signal },
    approve: async () => true, enabled: () => true, changed() {},
    connect: async (work: () => Promise<unknown>) => {
      if (++calls === 1) throw new Error("private host detail");
      return work().catch(() => { throw new Error("private failed receipt"); });
    },
    publish: async (apply: () => void) => {
      if (subject.snapshot().some(row => row.pending === "publishing")) throw new PluginIdleWindowTimeout("private blocker detail");
      apply();
    },
  } as unknown as NativeConnectionsOptions);
  try {
    await subject.reload();
    expect(subject.snapshot().map(row => [row.server, row.status, row.error])).toEqual([
      ["first", "failed", "Promi couldn’t start the connection."],
      ["second", "failed", "Promi couldn’t establish a session with the service."],
      ["third", "failed", "Promi was busy. Retry after active replies and background tasks finish."],
    ]);
    const status = nativeMcpStatus(subject);
    expect(status.servers).toMatchObject([{ failureStage: "start" }, { failureStage: "session" }, { failureStage: "busy" }]);
    expect(JSON.stringify(status)).not.toMatch(/private|couldn’t|Promi was busy/);
    expect(JSON.stringify(log.mock.calls)).not.toContain("private");
  } finally { log.mockRestore(); await subject.close(); rmSync(home, { recursive: true, force: true }); }
});

it.each(["idle", "revoked", "after install", "always busy"] as const)("only renews the idle wait before installation: %s", async outcome => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "connection-wait-")));
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const install = vi.fn(), connect = vi.fn(async (work: () => Promise<unknown>) => work());
  const first = new AbortController();
  let attempts = 0, closing = false, slots = 0;
  const subject = new NativeConnections({
    paths: createAppPaths({ home, env: {} }),
    runtime: { install, captureHostRegistration: () => ({}), pluginBindings: () => ({ secure: (tool: unknown) => tool, registry: { snapshot: () => ({ extension: () => undefined }) } }) },
    slots: { selected: () => false, signal: () => slots++ === 0 ? first.signal : new AbortController().signal },
    approve: async (name: string) => name !== "second", enabled: () => true, changed() {}, connect,
    publish: async (apply: () => void) => {
      if (closing) { apply(); return; }
      attempts++;
      if (attempts > 30) throw new Error("Exceeded the publication budget");
      if (outcome === "revoked" && attempts === 1) first.abort();
      if (outcome === "after install") apply();
      if (outcome === "after install" || outcome === "always busy" || attempts === 1) throw new PluginIdleWindowTimeout("busy");
      apply();
    },
  } as unknown as NativeConnectionsOptions);
  try {
    await subject.reload();
    const expected = outcome === "idle" || outcome === "revoked" ? "connected" : "failed";
    expect(subject.snapshot().map(row => row.status)).toEqual([outcome === "revoked" ? "not-connected" : expected, "disabled", expected]);
    expect(attempts).toBe(outcome === "after install" ? 1 : outcome === "always busy" ? 30 : 2);
    expect(connect).toHaveBeenCalledTimes(2);
    expect(install).toHaveBeenCalledTimes(outcome === "revoked" ? 1 : outcome === "always busy" ? 0 : 2);
  } finally { closing = true; log.mockRestore(); await subject.close(); rmSync(home, { recursive: true, force: true }); }
});
