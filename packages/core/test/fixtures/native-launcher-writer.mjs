// Test-only host scheduling gate; authority and both writers are real production owners.
import assert from "node:assert/strict";
import { prepareNativeBrowserProfile, releaseNativeBrowserProfile } from "../../../../apps/desktop/scripts/native-profile-launcher.mjs";
import { requirePasswordVerifier } from "../../../../apps/desktop/scripts/password-auth.mjs";
import { registerRuntimeInstance } from "../../../../apps/desktop/scripts/runtime-manifest.mjs";
const workspace = process.argv[2];
let registration;
try {
  const lease = await prepareNativeBrowserProfile(workspace);
  if (lease !== await prepareNativeBrowserProfile(workspace)) throw new Error("Repeated same-process hooks did not reuse the real object");
  await requirePasswordVerifier();
  registration = registerRuntimeInstance({ repositoryRoot: workspace, mode: "production", surface: "web", exposure: "local", launchCommand: "scratch-writer" });
  process.send({ state: "written" });
  const action = await new Promise(resolve => process.once("message", resolve));
  const originalRoot = process.env.PROMI_PROFILE_HOME;
  process.env.PROMI_PROFILE_HOME = `${originalRoot}-changed`;
  try { await assert.rejects(prepareNativeBrowserProfile(workspace), /admission refused/); }
  finally { process.env.PROMI_PROFILE_HOME = originalRoot; }
  assert.equal(lease, await prepareNativeBrowserProfile(workspace));
  if (action === "exit") process.exit(1); // Exercise installed synchronous exit cleanup.
  if (action === "fail") throw new Error("Owned scratch failure after real metadata writers");
  registration.markRunning({ origin: "http://127.0.0.1:1337", port: 1337 });
  registration.markStopped({ exitCode: 0 });
} catch {
  process.exitCode = 1;
} finally {
  releaseNativeBrowserProfile();
  process.disconnect?.();
}
