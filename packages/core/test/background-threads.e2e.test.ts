import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { it } from "vitest";

it("keeps delegated chats quiet and lets only their coordinator safely archive and restore idle workers", async () => {
  const workflow = fileURLToPath(new URL("./background-threads.e2e.mjs", import.meta.url));
  await promisify(execFile)(process.execPath, [workflow], {
    env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR },
    timeout: 60_000,
  });
}, 65_000);
