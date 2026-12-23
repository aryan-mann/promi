import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { pinNativeMcpFiles } from "../src/core/system/mcp/source-pin.js";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const scratch = () => { const root = realpathSync(mkdtempSync(join(tmpdir(), "mcp-pin-"))); roots.push(root); return root; };

it("names the config file and folder that other users can write", () => {
  const root = scratch(), shared = join(root, "shared"); mkdirSync(shared); chmodSync(shared, 0o775);
  const absent = join(shared, "mcp.json");
  expect(() => pinNativeMcpFiles([absent], [], () => {})).toThrow(`MCP configuration ${absent}: its folder ${shared} is writable by other users (run chmod go-w ${shared})`);
  chmodSync(shared, 0o755);
  writeFileSync(absent, "{}"); chmodSync(absent, 0o664);
  expect(() => pinNativeMcpFiles([absent], [], () => {})).toThrow(`is writable by other users (run chmod go-w ${absent})`);
  chmodSync(absent, 0o600);
  const pin = pinNativeMcpFiles([absent], [], () => {});
  expect(() => pin.assertCurrent()).not.toThrow(); pin.dispose();
});
