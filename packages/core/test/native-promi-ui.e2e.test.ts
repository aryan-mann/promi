import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { it } from "vitest";

it("validates direct inline UI, retries a display and discovers presets in a scratch chat", async () => {
  const workflow = fileURLToPath(new URL("./native-promi-ui.e2e.mjs", import.meta.url));
  await promisify(execFile)(process.execPath, [workflow], {
    env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR },
    timeout: 90_000,
  });
}, 95_000);
