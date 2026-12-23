// UNRUN. Real filesystem unit test of the backend wrapper, not an app integration claim.
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { NodeExecutionEnv } from "@promi/runtime/node";
import { context } from "@promi/runtime/native";
import { scopedChildFilesystem } from "../src/core/system/subagents/child-filesystem-env.js";
const bg = context.BACKGROUND_CONTEXT;
it("enforces the frozen read/write union on real native I/O and retained readers", async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "native-child-roots-")));
  const workspace = join(base, "workspace"), source = join(base, "source"), outside = join(base, "outside");
  for (const path of [workspace, source, outside]) await mkdir(path);
  await writeFile(join(source, "note.txt"), "READ_ONLY"); await writeFile(join(outside, "secret.txt"), "DENIED");
  await symlink(join(source, "note.txt"), join(workspace, "granted-link"));
  await symlink(join(outside, "secret.txt"), join(workspace, "escape-link"));
  const raw = new NodeExecutionEnv({ cwd: workspace, shellEnv: {} });
  let current = true;
  const env = scopedChildFilesystem(raw, { root: workspace, writable: true, roots: [{ path: workspace, access: "read-write" }, { path: source, access: "read" }], assertCurrent() { if (!current) throw new Error("revoked"); } });
  try {
    expect(await env.readTextFile(join(source, "note.txt"), bg)).toMatchObject({ ok: true, value: "READ_ONLY" });
    expect(await env.readTextFile("granted-link", bg)).toMatchObject({ ok: true, value: "READ_ONLY" });
    await expect(env.readTextFile("escape-link", bg)).rejects.toThrow();
    await expect(env.writeFile(join(source, "note.txt"), "NO", bg)).rejects.toThrow();
    await expect(env.writeFile("granted-link", "NO", bg)).rejects.toThrow();
    expect(await env.writeFile("output.txt", "ALLOWED", bg)).toMatchObject({ ok: true });
    const opened = await env.openTextLineReader(join(source, "note.txt"), bg);
    if (!opened.ok) throw opened.error;
    current = false;
    await expect(opened.value.readLine(bg)).rejects.toThrow("revoked");
    await opened.value.close(bg);
  } finally { await env.cleanup(bg); await rm(base, { recursive: true, force: true }); }
});
