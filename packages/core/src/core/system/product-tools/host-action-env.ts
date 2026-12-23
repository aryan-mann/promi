import type { ExecutionEnv } from "@promi/runtime/native";
import type { NodeExecutionEnv } from "@promi/runtime/node";

/** A genuine tools-only host action needs metadata, not ambient Node power.
 * Return a sealed native ExecutionEnv capability, not a Proxy over the real
 * backend: its prototype/descriptors must not expose unguarded Node methods.
 * Trusted plugin implementation I/O remains a separate, non-OS-sandbox boundary. */
export function closedHostActionEnvironment(env: NodeExecutionEnv, scope: { assertCurrent(): void }): ExecutionEnv {
  scope.assertCurrent();
  const denied = (): never => { scope.assertCurrent(); throw new Error("Host action environment has no ambient I/O capability"); };
  const closed: ExecutionEnv = {
    get id() { scope.assertCurrent(); return env.id; },
    get cwd() { scope.assertCurrent(); return env.cwd; },
    absolutePath: denied,
    joinPath: denied,
    readTextFile: denied,
    openTextLineReader: denied,
    readTextLines: denied,
    readBinaryFile: denied,
    openBinaryReader: denied,
    writeFile: denied,
    appendFile: denied,
    truncateFile: denied,
    flushFile: denied,
    renameFile: denied,
    fileInfo: denied,
    listDir: denied,
    listFiles: denied,
    openDirReader: denied,
    watch: denied,
    canonicalPath: denied,
    exists: denied,
    createDir: denied,
    remove: denied,
    createTempDir: denied,
    createTempFile: denied,
    exec: denied,
    // The unused backend must still be disposable after authority revocation.
    cleanup: ctx => env.cleanup(ctx),
  };
  Object.setPrototypeOf(closed, null);
  return Object.freeze(closed);
}
