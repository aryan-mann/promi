import type { BrowserWindow } from "electron";
import { afterEach, describe, expect, it } from "vitest";

import { ElectronCapabilityServer } from "./electron-capability.js";

describe("ElectronCapabilityServer", () => {
  const servers: ElectronCapabilityServer[] = [];

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => server.close()));
  });

  it("exposes only the authenticated allowlisted desktop operation", async () => {
    const window = {
      isVisible: () => true,
      isFocused: () => false,
    } as unknown as BrowserWindow;
    const server = new ElectronCapabilityServer(() => window);
    servers.push(server);
    await server.start();

    expect(await fetch(server.url, { method: "POST" })).toMatchObject({ status: 404 });
    const response = await fetch(server.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${server.bearerToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ operation: "get_desktop_context" }),
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      appName: "Promi",
      windowVisible: true,
      windowFocused: false,
    });
  });
});
