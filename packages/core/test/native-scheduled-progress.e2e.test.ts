import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { it } from "vitest";

it("approves exact observation code, wakes its chat at 1, exposes progress and rejects writes", async () => {
  const script = fileURLToPath(new URL("./native-scheduled-progress.e2e.mjs", import.meta.url));
  await promisify(execFile)(process.execPath, [script], {
    env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR }, timeout: 355_000,
  });
}, 360_000);
