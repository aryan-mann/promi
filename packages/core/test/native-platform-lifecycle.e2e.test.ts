import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { it } from "vitest";

it("wakes only the requesting chat with the confirmed rebuild outcome across core replacement", async () => {
  const workflow = fileURLToPath(new URL("./native-platform-lifecycle.e2e.mjs", import.meta.url));
  await promisify(execFile)(process.execPath, [workflow], {
    env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR },
    timeout: 60_000,
  });
}, 65_000);
