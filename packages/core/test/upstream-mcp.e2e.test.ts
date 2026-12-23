import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { it } from "vitest";

it("calls approved MCP tools over stdio and HTTP, authorizes app calls for the presenting server, and cancels closed views", async () => {
  const workflow = fileURLToPath(new URL("./native-connections.e2e.mjs", import.meta.url));
  await promisify(execFile)(process.execPath, [workflow], {
    env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR },
    timeout: 75_000,
  });
}, 80_000);

it("signs an approved HTTP service in with a local callback or a pasted redirect and calls its tool", async () => {
  const workflow = fileURLToPath(new URL("./native-connections-oauth.e2e.mjs", import.meta.url));
  await promisify(execFile)(process.execPath, [workflow], {
    env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR },
    timeout: 75_000,
  });
}, 80_000);

it("routes MCP forms to their calling chats and cancels unowned requests", async () => {
  const workflow = fileURLToPath(new URL("./native-mcp-elicitation.e2e.mjs", import.meta.url));
  await promisify(execFile)(process.execPath, [workflow], {
    env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR },
    timeout: 75_000,
  });
}, 80_000);

it("lists a plugin's MCP server off, connects it once turned on, and removes it with the plugin", async () => {
  const workflow = fileURLToPath(new URL("./native-plugin-mcp.e2e.mjs", import.meta.url));
  await promisify(execFile)(process.execPath, [workflow], {
    env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR },
    timeout: 75_000,
  });
}, 80_000);

it("lets a native plugin tool ask the calling chat yes or no, with a timeout", async () => {
  const workflow = fileURLToPath(new URL("./native-plugin-confirm.e2e.mjs", import.meta.url));
  await promisify(execFile)(process.execPath, [workflow], {
    env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR },
    timeout: 75_000,
  });
}, 80_000);

it("turns plugin code on only from the person's own action, and reloads approved code at startup", async () => {
  const workflow = fileURLToPath(new URL("./native-plugin-startup-approval.e2e.mjs", import.meta.url));
  await promisify(execFile)(process.execPath, [workflow], {
    env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR },
    timeout: 75_000,
  });
}, 80_000);
