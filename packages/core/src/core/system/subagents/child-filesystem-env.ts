import { lstatSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { context, type ExecutionEnv } from "@promi/runtime/native";

/** Guard the actual native backend and every retained reader. The frozen union
 * comes only from the concrete issuer; a supplied Context cannot renew it. */
export function scopedChildFilesystem(env: ExecutionEnv, scope: {
  root: string; writable: boolean; roots?: readonly { path: string; access: "read" | "read-write" }[]; assertCurrent(): void;
}): ExecutionEnv {
  scope.assertCurrent();
  const root = scope.root;
  const roots = scope.roots ?? [{ path: root, access: scope.writable ? "read-write" : "read" }];
  const within = (root: string, path: string) => { const part = relative(root, path); return !isAbsolute(part) && part !== ".." && !part.startsWith(`..${sep}`); };
  function check(input: unknown, write: boolean, missing: boolean) {
    scope.assertCurrent(); if (typeof input !== "string") throw new Error("Child filesystem capability unavailable");
    const path = resolve(root, input);
    const available = roots.filter(grant => !write || grant.access === "read-write");
    const granted = available.find(grant => within(grant.path, path));
    if (!granted || (write && roots.some(grant => path === grant.path))) throw new Error("Child filesystem root escape");
    // Every frozen root must still be canonical. Never let a replaced root turn
    // a read grant into an alias outside its original authority.
    for (const grant of roots) if (realpathSync(grant.path) !== grant.path) throw new Error("Child filesystem root changed");
    let ancestor = path;
    for (;;) {
      try {
        const stat = lstatSync(ancestor);
        if (write && stat.isSymbolicLink()) throw new Error("Child filesystem symlink write denied");
        if (!available.some(grant => within(grant.path, realpathSync(ancestor)))) throw new Error("Child filesystem symlink escape");
        break;
      } catch (error) {
        if (!(missing && error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
        const parent = dirname(ancestor);
        if (parent === ancestor || !within(granted.path, parent)) throw new Error("Child filesystem root escape"); ancestor = parent;
      }
    }
    if (write) for (let current = ancestor; current !== granted.path; current = dirname(current)) {
      if (lstatSync(current).isSymbolicLink()) throw new Error("Child filesystem symlink write denied");
    }
    scope.assertCurrent(); return path;
  }
  async function guarded<T>(io: () => Promise<T>): Promise<T> { scope.assertCurrent(); const result = await io(); scope.assertCurrent(); return result; }
  type Ctx = Parameters<ExecutionEnv["cleanup"]>[0];
  type Reader<K extends "openTextLineReader" | "openBinaryReader" | "openDirReader"> = Extract<Awaited<ReturnType<ExecutionEnv[K]>>, { ok: true }>["value"];
  function sealed<T extends object>(capability: T): T { Object.setPrototypeOf(capability, null); return Object.freeze(capability); }
  const textReader = (raw: Reader<"openTextLineReader">): Reader<"openTextLineReader"> => sealed<Reader<"openTextLineReader">>({ readLine: ctx => guarded(() => raw.readLine(ctx)), close: ctx => raw.close(ctx) });
  const binaryReader = (raw: Reader<"openBinaryReader">): Reader<"openBinaryReader"> => sealed<Reader<"openBinaryReader">>({
    info: ctx => guarded(() => raw.info(ctx)), read: (offset, length, ctx) => guarded(() => raw.read(offset, length, ctx)), scanLines: (options, ctx) => guarded(() => raw.scanLines(options, ctx)), close: ctx => raw.close(ctx),
  });
  const dirReader = (raw: Reader<"openDirReader">): Reader<"openDirReader"> => sealed<Reader<"openDirReader">>({ next: (maxEntries, ctx) => guarded(() => raw.next(maxEntries, ctx)), close: ctx => raw.close(ctx) });
  async function opened<T extends { close(ctx: Ctx): Promise<void> }, E>(io: () => Promise<{ ok: true; value: T } | { ok: false; error: E }>, wrap: (raw: T) => T, ctx: Ctx): Promise<{ ok: true; value: T } | { ok: false; error: E }> {
    scope.assertCurrent(); const result = await io();
    try { scope.assertCurrent(); if (!result.ok) return result; ctx.abortSignal?.throwIfAborted(); return { ...result, value: wrap(result.value) }; }
    catch (error) { if (result.ok) { try { await result.value.close(context.BACKGROUND_CONTEXT); } catch {} } throw error; }
  }
  const denied = (): never => { scope.assertCurrent(); throw new Error("Child environment operation unavailable"); };
  const closed: ExecutionEnv = {
    get id() { scope.assertCurrent(); return env.id; }, get cwd() { scope.assertCurrent(); return root; },
    absolutePath: (path, ctx) => guarded(() => env.absolutePath(check(path, false, true), ctx)),
    joinPath: (parts, ctx) => guarded(() => env.absolutePath(check(resolve(root, ...parts), false, true), ctx)),
    readTextFile: (path, ctx) => guarded(() => env.readTextFile(check(path, false, false), ctx)),
    openTextLineReader: (path, ctx) => opened(() => env.openTextLineReader(check(path, false, false), ctx), textReader, ctx),
    readTextLines: (path, options, ctx) => guarded(() => env.readTextLines(check(path, false, false), options, ctx)),
    readBinaryFile: (path, ctx) => guarded(() => env.readBinaryFile(check(path, false, false), ctx)),
    openBinaryReader: (path, options, ctx) => opened(() => env.openBinaryReader(check(path, false, false), options, ctx), binaryReader, ctx),
    writeFile: (path, content, ctx) => guarded(() => env.writeFile(check(path, true, true), content, ctx)),
    fileInfo: (path, ctx) => guarded(() => env.fileInfo(check(path, false, true), ctx)),
    canonicalPath: (path, ctx) => guarded(() => env.canonicalPath(check(path, false, true), ctx)),
    exists: (path, ctx) => guarded(() => env.exists(check(path, false, true), ctx)),
    listDir: (path, ctx) => guarded(() => env.listDir(check(path, false, false), ctx)),
    openDirReader: (path, ctx) => opened(() => env.openDirReader(check(path, false, false), ctx), dirReader, ctx),
    appendFile: denied, truncateFile: denied, flushFile: denied, renameFile: denied, listFiles: denied, watch: denied, createDir: denied, remove: denied, createTempDir: denied, createTempFile: denied, exec: denied,
    cleanup: ctx => env.cleanup(ctx),
  };
  Object.setPrototypeOf(closed, null); return Object.freeze(closed);
}
