import { lstatSync, readFileSync, realpathSync, watch, type FSWatcher } from "node:fs";
import { dirname, isAbsolute, basename, relative, sep } from "node:path";
import { createHash } from "node:crypto";
import type { NativeSourceGuard } from "../../vault/private-authority.js";

const denied = (path?: string, reason = "changed or is not owned by this user") =>
  new Error(path ? `MCP configuration ${path}: ${reason}` : `MCP configuration source ${reason}`);
/** Pin original file/directory incarnations, not just equal bytes. Every observed mutation
 * poisons the pin permanently, including A->B->A. No automatic reload/activation watcher. */
export function pinNativeMcpFiles(paths: readonly string[], signals: readonly AbortSignal[], assertEnabled: () => void): NativeSourceGuard {
  const controller = new AbortController(), watchers: FSWatcher[] = [];
  const signal = AbortSignal.any([controller.signal, ...signals]);
  let disposed = false;
  const dispose = () => { if (disposed) return; disposed = true; controller.abort(); for (const w of watchers) w.close(); };
  const uid = process.getuid?.();
  function identity(path: string): string {
    if (uid === undefined || !isAbsolute(path)) throw denied(path);
    let parent = dirname(path);
    while (!lstatSync(parent, { throwIfNoEntry: false })) { const next = dirname(parent); if (next === parent) throw denied(path); parent = next; }
    const dir = lstatSync(parent, { bigint: true });
    if (!dir.isDirectory() || dir.isSymbolicLink() || realpathSync(parent) !== parent || dir.uid !== BigInt(uid)) throw denied(path, `its folder ${parent} must be a real folder you own`);
    if ((dir.mode & 0o022n) !== 0n) throw denied(path, `its folder ${parent} is writable by other users (run chmod go-w ${parent})`);
    const file = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    const stamp = (s: typeof dir) => [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs, s.mode].map(String);
    const parentStamp = [String(dir.dev), String(dir.ino), String(dir.mode), String(dir.uid)];
    if (!file) return JSON.stringify([parent, parentStamp, "absent"]);
    if (!file.isFile() || file.isSymbolicLink() || file.nlink !== 1n || file.uid !== BigInt(uid) || file.size > 4n * 1024n * 1024n || realpathSync(path) !== path) throw denied(path, "must be a regular file you own, under 4 MiB");
    if ((file.mode & 0o022n) !== 0n) throw denied(path, `is writable by other users (run chmod go-w ${path})`);
    const bytes = readFileSync(path), after = lstatSync(path, { bigint: true });
    if (JSON.stringify(stamp(after)) !== JSON.stringify(stamp(file))) throw denied();
    return JSON.stringify([parent, parentStamp, stamp(file), createHash("sha256").update(bytes).digest("hex")]);
  }
  const files = [...new Set(paths)].sort(), stamps = new Map<string, string>();
  try {
    assertEnabled(); signal.throwIfAborted();
    for (const file of files) {
      const before = identity(file);
      let directory = dirname(file);
      while (!lstatSync(directory, { throwIfNoEntry: false })) directory = dirname(directory);
      const component = relative(directory, file).split(sep)[0];
      const watcher = watch(directory, { persistent: false }, (event, name) => {
        if (name === null || String(name) === component || (event === "rename" && String(name) === basename(directory))) dispose();
      });
      watcher.on("error", dispose); watchers.push(watcher);
      if (identity(file) !== before) throw denied(file); stamps.set(file, before);
    }
    const assertCurrent = () => {
      try { signal.throwIfAborted(); assertEnabled(); for (const file of files) if (identity(file) !== stamps.get(file)) throw denied(); }
      catch { dispose(); throw denied(); }
    };
    signal.addEventListener("abort", dispose, { once: true });
    assertCurrent();
    return { signal, assertCurrent, assertFresh: async () => assertCurrent(), dispose };
  } catch (error) { dispose(); throw error instanceof Error && error.message.startsWith("MCP configuration ") ? error : denied(); }
}
