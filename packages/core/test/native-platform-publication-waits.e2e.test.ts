import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { it } from "vitest";

it("shares overlapping reloads, keeps unchanged plugins and admits chats while waiting for idle", async () => {
  const workflow = fileURLToPath(new URL("./native-platform-publication-waits.e2e.mjs", import.meta.url));
  await promisify(execFile)(process.execPath, [workflow], {
    env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR },
    timeout: 60_000,
  });
}, 65_000);
