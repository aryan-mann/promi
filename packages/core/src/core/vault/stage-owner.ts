/** Dedicated standalone factory, never an ordinary NativeProfile claim exemption. */
import type { AppPaths } from "@promi/config";
import { acquireNativeVaultStageLock } from "../prompts/profile.js";
import { openNativeVaultConversion } from "../models/storage.js";
import { assertHumanPrivatePaths } from "./human-private-paths.js";

export function acquireNativeVaultConversionStage(paths: AppPaths, recover: boolean, requestedRoot: string) {
  assertHumanPrivatePaths(paths, requestedRoot); // Pure equality/fixed-path refusal BEFORE claim.
  const lock = acquireNativeVaultStageLock(paths);
  let conversion: ReturnType<typeof openNativeVaultConversion> | undefined;
  try {
    // Complete actual fixed source/config/marker/fence tuple admission BEFORE returning.
    conversion = openNativeVaultConversion({ paths, lock, recover, hostPrivateAuth: "fixed-verifier" });
    const owned = conversion;
    if (owned.availableActions().length === 0) throw new Error("No admitted private recovery action");
    let closed = false;
    return Object.freeze({
      convert: owned.convert,
      finishRecovery: owned.finishRecovery,
      cancel() { owned.close(); },
      reviewSnapshot: owned.reviewSnapshot,
      availableActions: owned.availableActions,
      authenticateHost: owned.authenticateHost,
      hostAuthorized: owned.hostAuthorized,
      assertCurrent() {
        if (closed) throw new Error("Private stage closed");
        lock.assertCurrent(); owned.reviewSnapshot();
      },
      close() {
        if (closed) return;
        closed = true;
        owned.close();
        lock.release(); // Lost acquisition cannot unlink a replacement owner.
      },
    });
  } catch (error) {
    conversion?.close();
    try { lock.release(); } catch { /* Never remove foreign ownership. */ }
    throw error;
  }
}
