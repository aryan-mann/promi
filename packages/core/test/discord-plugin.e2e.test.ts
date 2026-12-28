import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { it } from "vitest";

it("guides Discord setup while off, verifies a private connection, sends safe replies and rejects unsafe files", async () => {
  const workflow = fileURLToPath(new URL("./discord-plugin.e2e.mjs", import.meta.url));
  await promisify(execFile)(process.execPath, [workflow], {
    env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR }, timeout: 60_000,
  });
}, 65_000);
