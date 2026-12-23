import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { it } from "vitest";

it("opens permission-scoped binary plugin channels in the built core and detaches them on close and revocation", async () => {
  await promisify(execFile)(process.execPath, [fileURLToPath(new URL("./plugin-page-channels.e2e.mjs", import.meta.url))], {
    env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR }, timeout: 75_000,
  });
}, 80_000);
