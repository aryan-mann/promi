// UNRUN. Focused environment unit: real Node filesystem backend, synthetic scope
// callback. The delayed-read spy below is an explicit I/O scheduling collaborator,
// not evidence of native receipt/admission integration (covered separately).
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeExecutionEnv } from "@promi/runtime/node";
import { context, type ExecutionEnv } from "@promi/runtime/native";
import { expect, it, vi } from "vitest";
import { scopedChildFilesystem } from "../src/core/system/subagents/child-filesystem-env.js";

const ctx = context.BACKGROUND_CONTEXT;
it("UNRUN unit: frozen null-prototype descriptors preserve read-only/write scopes and revocation", async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "promi-child-reflection-"));
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  await writeFile(join(workspace, "note.txt"), "allowed");
  await writeFile(join(root, "outside.txt"), "outside");
  await symlink(join(root, "outside.txt"), join(workspace, "escape"));
  await symlink(join(workspace, "note.txt"), join(workspace, "inside-link"));
  const node = new NodeExecutionEnv({ cwd: workspace, shellEnv: {} });
  let revoked = false;
  const scope = { root: workspace, writable: false, assertCurrent() { if (revoked) throw new Error("revoked"); } };
  try {
    const closed = scopedChildFilesystem(node, scope);
    expect(Object.getPrototypeOf(closed)).toBeNull();
    expect(Object.isFrozen(closed)).toBe(true);
    expect(Reflect.get(closed, "then")).toBeUndefined();
    for (const property of ["shellEnv", "activeChildPids", "constructor", "__proto__"]) {
      expect(Object.getOwnPropertyDescriptor(closed, property)).toBeUndefined();
      expect(Reflect.get(closed, property)).toBeUndefined();
    }
    const read: ExecutionEnv["readTextFile"] = Object.getOwnPropertyDescriptor(closed, "readTextFile")!.value;
    const write: ExecutionEnv["writeFile"] = Object.getOwnPropertyDescriptor(closed, "writeFile")!.value;
    expect(await read.call(node, "note.txt", ctx)).toEqual({ ok: true, value: "allowed" });
    for (const path of ["../outside.txt", "escape"]) await expect(read(path, ctx)).rejects.toThrow();
    await expect(write("note.txt", "bad", ctx)).rejects.toThrow();
    expect(Reflect.set(closed, "cwd", root)).toBe(false);
    expect(() => Object.setPrototypeOf(closed, node)).toThrow();
    for (const name of ["exec", "watch", "appendFile", "truncateFile", "flushFile", "renameFile", "listFiles", "createDir", "remove", "createTempDir", "createTempFile"]) {
      expect(() => Object.getOwnPropertyDescriptor(closed, name)!.value()).toThrow("operation unavailable");
    }
    const writable = scopedChildFilesystem(node, { ...scope, writable: true });
    const missing = await writable.canonicalPath("missing/deep.txt", ctx);
    expect(missing).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await writable.writeFile("new.txt", "written", ctx)).toMatchObject({ ok: true });
    expect(await readFile(join(workspace, "new.txt"), "utf8")).toBe("written");
    for (const path of ["../outside.txt", "escape", "inside-link", "."]) await expect(writable.writeFile(path, "bad", ctx)).rejects.toThrow();
    revoked = true;
    expect(() => closed.cwd).toThrow("revoked");
    expect(() => Object.getOwnPropertyDescriptor(closed, "id")!.get!.call(node)).toThrow("revoked");
    await expect(read("note.txt", ctx)).rejects.toThrow("revoked");
    await expect(writable.writeFile("new.txt", "bad", ctx)).rejects.toThrow("revoked");
    expect(() => closed.exec("unused", undefined, ctx)).toThrow("revoked");
    await closed.cleanup(ctx); // Disposal deliberately survives revocation.
  } finally { await node.cleanup(ctx); await rm(root, { recursive: true, force: true }); }
});

it("UNRUN unit: descriptor-extracted I/O and path helpers reassert after await", async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "promi-child-await-"));
  await writeFile(join(root, "note.txt"), "allowed");
  const node = new NodeExecutionEnv({ cwd: root, shellEnv: {} });
  let revoked = false;
  try {
    const closed = scopedChildFilesystem(node, { root, writable: false, assertCurrent() { if (revoked) throw new Error("revoked"); } });
    // Explicit scheduling substitutes only: resolve an actual native result after
    // revocation. No synthetic Models, API, receipt or authority is introduced.
    const actualRead = node.readTextFile.bind(node);
    const actualAbsolute = node.absolutePath.bind(node);
    for (const name of ["readTextFile", "absolutePath", "joinPath"] as const) {
      revoked = false;
      let entered!: () => void, release!: () => void;
      const started = new Promise<void>(resolve => { entered = resolve; });
      const held = new Promise<void>(resolve => { release = resolve; });
      const spy = name === "readTextFile"
        ? vi.spyOn(node, "readTextFile").mockImplementation(async (path, ctx) => { const result = await actualRead(path, ctx); entered(); await held; return result; })
        : vi.spyOn(node, "absolutePath").mockImplementation(async (path, ctx) => { const result = await actualAbsolute(path, ctx); entered(); await held; return result; });
      const descriptor = Object.getOwnPropertyDescriptor(closed, name)!;
      const pending: Promise<unknown> = descriptor.value(name === "joinPath" ? ["note.txt"] : "note.txt", ctx);
      const rejected = expect(pending).rejects.toThrow("revoked");
      await started; revoked = true; release();
      await rejected; spy.mockRestore();
    }
  } finally { vi.restoreAllMocks(); await node.cleanup(ctx); await rm(root, { recursive: true, force: true }); }
});
