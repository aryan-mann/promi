import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";

import { launchCore } from "../../scripts/lifecycle-process.mjs";

let root: string | undefined;
afterEach(() => { if (root) rmSync(root, { recursive: true, force: true }); });

describe("application stop", () => {
  it("ends a process that ignores shutdown only when a forced stop was requested", async () => {
    root = mkdtempSync(join(tmpdir(), "promi-forced-stop-"));
    const started = join(root, "started");
    const entry = join(root, "stuck.mjs");
    writeFileSync(entry, `import { writeFileSync } from "node:fs";
process.on("SIGTERM", () => {});
writeFileSync(${JSON.stringify(started)}, "");
setInterval(() => {}, 1000);
`);
    const onExit = vi.fn();
    const child = launchCore(entry, root, { key: "scratch-key", lifecycleUrl: "http://127.0.0.1:1", onExit });
    await vi.waitFor(() => expect(existsSync(started)).toBe(true));

    let exited = false;
    void child.stop().then(() => { exited = true; });
    await delay(500);
    expect(exited).toBe(false);

    await child.stop({ forceAfterMs: 100 });
    expect(onExit).toHaveBeenCalledWith({ code: null, signal: "SIGKILL" });
  });
});
