import { openNativeApplication } from "./bootstrap.js";
import { parseNativeElectronCallback } from "../../features/desktop/electron.js";

// Launch-only pair, captured together before any provider/plugin/tool environment opens.
const lifecycleKey = process.env.PROMI_LIFECYCLE_KEY;
const lifecycleUrl = process.env.PROMI_LIFECYCLE_URL;
const startPaused = process.env.PROMI_LIFECYCLE_START_PAUSED === "1";
delete process.env.PROMI_LIFECYCLE_KEY;
delete process.env.PROMI_LIFECYCLE_URL;
delete process.env.PROMI_LIFECYCLE_START_PAUSED;

async function main() {
  const callbackUrl = process.env.PROMI_ELECTRON_CALLBACK_URL;
  const callbackToken = process.env.PROMI_ELECTRON_CALLBACK_TOKEN;
  delete process.env.PROMI_ELECTRON_CALLBACK_URL;
  delete process.env.PROMI_ELECTRON_CALLBACK_TOKEN;
  const electronCallback = parseNativeElectronCallback(callbackUrl, callbackToken);
  const app = await openNativeApplication({ lifecycleKey, startPaused, electronCallback,
    ...(lifecycleKey && lifecycleUrl ? { supervisorControl: { url: lifecycleUrl, key: lifecycleKey } } : {}) });
  process.stdout.write(`${JSON.stringify({ type: "promi-core-ready", ...app.connection })}\n`);
  let closing = false;
  const close = async () => {
    if (closing) return; closing = true; clearInterval(watch);
    try { await app.close(); process.exitCode = 0; }
    catch { process.stderr.write("Native shutdown did not complete cleanly; inspect private diagnostics before restarting.\n"); process.exitCode = 1; }
  };
  const parent = process.ppid;
  const watch = setInterval(() => { if (process.ppid !== parent) void close(); }, 1000);
  watch.unref();
  process.on("SIGINT", () => void close()); process.on("SIGTERM", () => void close());
}
main().catch((error: unknown) => {
  process.stderr.write("Native startup failed. Check private profile configuration; no readiness was published.\n");
  // Opt-in operator diagnostics only; the default output stays non-revealing.
  if (process.env.PROMI_DEBUG_STARTUP === "1") process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exitCode = 1;
});
