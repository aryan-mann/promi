import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { CoreSupervisor } from "./core-supervisor.js";

describe("CoreSupervisor", () => {
  it("kills a hung startup before allowing another attempt", async () => {
    const root = mkdtempSync(join(tmpdir(), "prom-supervisor-"));
    const entry = join(root, "hung-core.mjs");
    writeFileSync(
      entry,
      `
process.on("SIGTERM", () => {});
setInterval(() => {}, 1_000);
`,
    );
    const supervisor = new CoreSupervisor({
      entry,
      env: {},
      onLog: vi.fn(),
      onUnexpectedExit: vi.fn(),
      startupTimeoutMs: 20,
      shutdownTimeoutMs: 20,
    });

    await expect(supervisor.start()).rejects.toThrow("did not become ready");
    await expect(supervisor.start()).rejects.toThrow("did not become ready");
    await supervisor.stop();
  });
});
