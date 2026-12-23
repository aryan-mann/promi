// Process-local lifetime management, NOT a second authority. `lease` is the actual
// ProfileLock object returned by the compiled native owner / runtime factory.
// Imported by native-profile-launcher; separate from build-prerequisite orchestration.
let lease;
let scope;
let closed = false;
let installed = false;
const startupSignals = new Map();

export function retainNativeLauncher(owner, workspaceRoot) {
  const paths = owner.nativeLauncherPaths();
  const next = JSON.stringify([workspaceRoot, paths]);
  if (scope !== undefined && scope !== next) throw new Error("Native launcher profile scope changed; start a new process");
  if (closed) throw new Error("Native launcher lease has already ended; start a new process");
  if (lease) return lease;
  // No await between actual acquisition and retention/cleanup registration.
  lease = owner.acquireNativeLauncherProfile(paths);
  scope = next;
  if (!installed) {
    installed = true;
    process.once("exit", releaseAtExit);
    process.once("beforeExit", releaseAtExit);
    // Before the browser owns signals there is no running application child.
    // Exit rather than merely releasing and allowing writes to continue unleased.
    for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]]) {
      const handler = () => process.exit(code);
      startupSignals.set(signal, handler);
      process.on(signal, handler);
    }
  }
  return lease;
}

export function browserOwnsNativeLauncherSignals() {
  // Call synchronously AFTER registering browser shutdown callbacks, before Vite.
  for (const [signal, handler] of startupSignals) process.off(signal, handler);
  startupSignals.clear();
}

export function releaseNativeBrowserProfile() {
  if (!lease) return;
  lease.release();
  lease = undefined;
  closed = true;
  browserOwnsNativeLauncherSignals();
}

function releaseAtExit() {
  try { releaseNativeBrowserProfile(); }
  catch {
    // Never unlink an owner that failed the real owner's validation. No private diagnostics.
    process.stderr.write("Native launcher lease could not be released; inspect ownership while stopped.\n");
    process.exitCode = 1;
  }
}
