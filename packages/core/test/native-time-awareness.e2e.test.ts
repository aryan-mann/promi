import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { it } from "vitest";

it("carries the browser timezone through an attached text send without changing the transcript", async () => {
  const script = fileURLToPath(new URL("./native-time-awareness.e2e.mjs", import.meta.url));
  await promisify(execFile)(process.execPath, [script], {
    env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, TZ: "Asia/Kathmandu" },
    timeout: 45_000,
  });
}, 50_000);
