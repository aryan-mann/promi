// UNRUN focused units: real Node handles/files; synthetic synchronous scope and
// explicitly labeled scheduling spies. Not receipt/admission integration evidence.
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeExecutionEnv } from "@promi/runtime/node";
import { context, type ExecutionEnv } from "@promi/runtime/native";
import { expect, it, vi } from "vitest";
import { scopedChildFilesystem } from "../src/core/system/subagents/child-filesystem-env.js";
const bg = context.BACKGROUND_CONTEXT;
type Reader<K extends "openTextLineReader" | "openBinaryReader" | "openDirReader"> = Extract<Awaited<ReturnType<ExecutionEnv[K]>>, { ok: true }>["value"];
function gate() { let resolve!: () => void; const promise = new Promise<void>(yes => { resolve = yes; }); return { promise, resolve }; }
async function fixture() {
  const root = await mkdtemp(join(await realpath(tmpdir()), "promi-reader-scope-"));
  await writeFile(join(root, "note.txt"), "alpha\nbeta\n");
  const node = new NodeExecutionEnv({ cwd: root, shellEnv: {} });
  let revoked = false;
  const env = scopedChildFilesystem(node, { root, writable: false, assertCurrent() { if (revoked) throw new Error("original scope revoked"); } });
  const closers: (() => Promise<void>)[] = [];
  return { root, node, env, revoke() { revoked = true; },
    track<T extends { close(ctx: typeof bg): Promise<void> }>(reader: T): T { closers.push(() => reader.close(bg)); return reader; },
    async dispose() { try { for (const close of closers.reverse()) await close(); } finally { vi.restoreAllMocks(); await node.cleanup(bg); await rm(root, { recursive: true, force: true }); } },
  };
}
function sealed(reader: object, names: string[]) {
  expect(Object.isFrozen(reader)).toBe(true);
  expect(Object.getPrototypeOf(reader)).toBeNull();
  expect(Reflect.ownKeys(reader).sort()).toEqual([...names].sort());
  for (const name of names) {
    const descriptor = Object.getOwnPropertyDescriptor(reader, name)!;
    expect(typeof descriptor.value).toBe("function");
    expect(descriptor.writable).toBe(false); expect(descriptor.configurable).toBe(false);
  }
  expect(Reflect.get(reader, "constructor")).toBeUndefined();
  expect(Reflect.get(reader, "__proto__")).toBeUndefined();
}
it("UNRUN readers: native line/binary/scan/directory behavior, descriptors and close after revocation", async () => {
  const f = await fixture();
  try {
    const t = await f.env.openTextLineReader("note.txt", bg); if (!t.ok) throw t.error;
    const b = await f.env.openBinaryReader("note.txt", { noFollow: true }, bg); if (!b.ok) throw b.error;
    const d = await f.env.openDirReader(".", bg); if (!d.ok) throw d.error;
    f.track(t.value); f.track(b.value); f.track(d.value);
    sealed(t.value, ["readLine", "close"]); sealed(b.value, ["info", "read", "scanLines", "close"]); sealed(d.value, ["next", "close"]);
    expect(await t.value.readLine(bg)).toMatchObject({ ok: true, value: { text: "alpha", terminated: true } });
    expect(await t.value.readLine(bg)).toMatchObject({ ok: true, value: { text: "beta", terminated: true } });
    expect(await t.value.readLine(bg)).toEqual({ ok: true, value: undefined });
    expect(await b.value.info(bg)).toMatchObject({ ok: true, value: { path: join(f.root, "note.txt"), size: 11 } });
    const read: Reader<"openBinaryReader">["read"] = Object.getOwnPropertyDescriptor(b.value, "read")!.value;
    expect(await read(0, 5, bg)).toEqual({ ok: true, value: new TextEncoder().encode("alpha") });
    expect(await b.value.scanLines({ startLine: 0, endLine: 1 }, bg)).toMatchObject({ ok: true, value: { newlines: 2, start: 0, end: 5 } });
    expect(await d.value.next(10, bg)).toMatchObject({ ok: true, value: { done: true, entries: [{ name: "note.txt" }] } });
    // Native failures remain Result values, not reconstructed exceptions.
    const cancelled = context.withCancel(bg); cancelled.cancel(new Error("cancelled native read"));
    expect(await b.value.read(0, 5, cancelled.context)).toMatchObject({ ok: false, error: { code: "aborted" } });
    expect(await f.env.openBinaryReader("note.txt", undefined, cancelled.context)).toMatchObject({ ok: false, error: { code: "aborted" } });
    const failed = await f.env.openBinaryReader(".", undefined, bg);
    expect(failed).toMatchObject({ ok: false, error: { code: "is_directory" } });
    expect(await f.env.canonicalPath("absent/deep.txt", bg)).toMatchObject({ ok: false, error: { code: "not_found" } });
    f.revoke();
    await expect(read(0, 5, bg)).rejects.toThrow("original scope revoked");
    await expect(b.value.info(bg)).rejects.toThrow("original scope revoked");
    await expect(b.value.scanLines({ startLine: 0 }, bg)).rejects.toThrow("original scope revoked");
    await expect(t.value.readLine(bg)).rejects.toThrow("original scope revoked");
    await expect(d.value.next(10, bg)).rejects.toThrow("original scope revoked");
    await t.value.close(bg); await b.value.close(bg); await d.value.close(bg);
  } finally { await f.dispose(); }
});

for (const method of ["readLine", "info", "read", "scanLines", "next"] as const) it(`UNRUN readers: ${method} rechecks original scope after awaited native I/O`, async () => {
  const f = await fixture(), entered = gate(), release = gate();
  try {
    // Only scheduling is substituted. The returned Result and raw handles are real.
    const tr = await f.node.openTextLineReader("note.txt", bg); if (!tr.ok) throw tr.error;
    const br = await f.node.openBinaryReader("note.txt", undefined, bg); if (!br.ok) throw br.error;
    const dr = await f.node.openDirReader(".", bg); if (!dr.ok) throw dr.error;
    f.track(tr.value); f.track(br.value); f.track(dr.value);
    vi.spyOn(f.node, "openTextLineReader").mockResolvedValue(tr);
    vi.spyOn(f.node, "openBinaryReader").mockResolvedValue(br);
    vi.spyOn(f.node, "openDirReader").mockResolvedValue(dr);
    async function held<T>(result: Promise<T>): Promise<T> { const value = await result; entered.resolve(); await release.promise; return value; }
    let invoke!: () => Promise<unknown>;
    if (method === "readLine") {
      const original = tr.value.readLine.bind(tr.value);
      vi.spyOn(tr.value, "readLine").mockImplementation(ctx => held(original(ctx)));
      const wrapped = await f.env.openTextLineReader("note.txt", bg); if (!wrapped.ok) throw wrapped.error;
      invoke = () => wrapped.value.readLine(bg);
    } else if (method === "next") {
      const original = dr.value.next.bind(dr.value);
      vi.spyOn(dr.value, "next").mockImplementation((n, ctx) => held(original(n, ctx)));
      const wrapped = await f.env.openDirReader(".", bg); if (!wrapped.ok) throw wrapped.error;
      invoke = () => wrapped.value.next(1, bg);
    } else {
      if (method === "info") {
        const original = br.value.info.bind(br.value);
        vi.spyOn(br.value, "info").mockImplementation(ctx => held(original(ctx)));
      } else if (method === "read") {
        const original = br.value.read.bind(br.value);
        vi.spyOn(br.value, "read").mockImplementation((offset, length, ctx) => held(original(offset, length, ctx)));
      } else {
        const original = br.value.scanLines.bind(br.value);
        vi.spyOn(br.value, "scanLines").mockImplementation((options, ctx) => held(original(options, ctx)));
      }
      const wrapped = await f.env.openBinaryReader("note.txt", undefined, bg); if (!wrapped.ok) throw wrapped.error;
      invoke = method === "info" ? () => wrapped.value.info(bg) : method === "read" ? () => wrapped.value.read(0, 5, bg) : () => wrapped.value.scanLines({ startLine: 0 }, bg);
    }
    const assertion = expect(invoke()).rejects.toThrow("original scope revoked");
    await entered.promise; f.revoke(); release.resolve(); await assertion;
  } finally { release.resolve(); await f.dispose(); }
});

for (const kind of ["text", "binary", "dir"] as const) for (const reason of ["revoked", "aborted"] as const) it(`UNRUN readers: ${kind} successful open discarded after ${reason} closes actual handle`, async () => {
  const f = await fixture(), entered = gate(), release = gate();
  const cancellation = context.withCancel(bg);
  try {
    // Capture a real successful native open, holding its publication for a source
    // change/cancellation. Spies do not manufacture a handle, Result or authority.
    let closes = 0;
    let invoke!: () => Promise<unknown>;
    async function delayed<T>(result: T): Promise<T> { entered.resolve(); await release.promise; return result; }
    if (kind === "text") {
      const result = await f.node.openTextLineReader("note.txt", bg); if (!result.ok) throw result.error;
      const raw = f.track(result.value), close = raw.close.bind(raw);
      vi.spyOn(raw, "close").mockImplementation(async ctx => { expect(ctx.abortSignal?.aborted).not.toBe(true); closes++; await close(ctx); });
      vi.spyOn(f.node, "openTextLineReader").mockImplementation(() => delayed(result));
      invoke = () => f.env.openTextLineReader("note.txt", cancellation.context);
    } else if (kind === "binary") {
      const result = await f.node.openBinaryReader("note.txt", undefined, bg); if (!result.ok) throw result.error;
      const raw = f.track(result.value), close = raw.close.bind(raw);
      vi.spyOn(raw, "close").mockImplementation(async ctx => { expect(ctx.abortSignal?.aborted).not.toBe(true); closes++; await close(ctx); });
      vi.spyOn(f.node, "openBinaryReader").mockImplementation(() => delayed(result));
      invoke = () => f.env.openBinaryReader("note.txt", undefined, cancellation.context);
    } else {
      const result = await f.node.openDirReader(".", bg); if (!result.ok) throw result.error;
      const raw = f.track(result.value), close = raw.close.bind(raw);
      vi.spyOn(raw, "close").mockImplementation(async ctx => { expect(ctx.abortSignal?.aborted).not.toBe(true); closes++; await close(ctx); });
      vi.spyOn(f.node, "openDirReader").mockImplementation(() => delayed(result));
      invoke = () => f.env.openDirReader(".", cancellation.context);
    }
    const assertion = expect(invoke()).rejects.toThrow();
    await entered.promise;
    if (reason === "revoked") f.revoke(); else cancellation.cancel(new Error("opening cancelled"));
    release.resolve(); await assertion;
    expect(closes).toBe(1); // Before fixture cleanup, and before a wrapper escapes.
  } finally { release.resolve(); cancellation.cancel(); await f.dispose(); }
});
