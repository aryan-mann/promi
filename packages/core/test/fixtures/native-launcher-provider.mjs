// Test-only serve entry: real native app/listener/lock/stores, sole provider substitution.
// Copied beside the compiled native-bootstrap in a scratch browser-host layout.
import assert from "node:assert/strict";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fauxProvider } from "@promi/runtime/models";
import { createAppPaths, openPluginlessNativeApplication } from "./native-bootstrap.mjs";

const paths = createAppPaths();
assert.equal(readFileSync(join(paths.root, "native-profile.v1.json"), "utf8"), '{"format":"promi-native-sqlite","version":1}\n');
assert.equal(lstatSync(join(paths.root, "native-profile.v1.json")).mode & 0o777, 0o600);
assert.equal(existsSync(join(paths.root, "password-verifier.json")), true);
assert.equal(existsSync(process.env.PROMI_RUNTIME_MANIFEST), true);
assert.equal(existsSync(paths.coreLockDir), false); // Preparation child actually released.
const app = await openPluginlessNativeApplication({ paths, scriptedProviders: [fauxProvider().provider] });
const health = await fetch(`${app.connection.httpOrigin}/health`, { headers: { Authorization: `Bearer ${app.connection.token}` } });
assert.equal(health.status, 200);
await health.arrayBuffer();
process.stdout.write(`${JSON.stringify({ type: "promi-core-ready", ...app.connection })}\n`);
let closing = false;
const parent = process.ppid;
const watch = setInterval(() => { if (process.ppid !== parent) void close(); }, 1000);
watch.unref();
async function close() {
  if (closing) return;
  closing = true;
  clearInterval(watch);
  try { await app.close(); } finally { process.exit(0); }
}
process.on("SIGINT", () => void close());
process.on("SIGTERM", () => void close());
