import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { it } from "vitest";

it("publishes a stylesheet during active work and wakes only the requesting chat", async () => {
  const script = fileURLToPath(new URL("./native-plugin-style-wake.e2e.mjs", import.meta.url));
  await promisify(execFile)(process.execPath, [script], {
    env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR }, timeout: 355_000,
  });
}, 360_000);
