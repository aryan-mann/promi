import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createAppPaths } from "@promi/config";
import { MAX_CHAT_UPLOAD_BYTES } from "@promi/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { readCanvasFile } from "../src/features/canvas/files.js";
import { ChatUploads, safeUploadName } from "../src/core/chats/uploads.js";
import { TrustedDirectories } from "../src/core/filesystem/trusted-directories.js";

const cleanups: (() => void)[] = [];
afterEach(() => { for (const fn of cleanups.splice(0).reverse()) fn(); });
const now = () => new Date("2026-12-07T02:15:00.000Z");
function fixture() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "promi-uploads-")));
  const paths = createAppPaths({ home, env: {} });
  mkdirSync(paths.root, { mode: 0o700 });
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  let uploads = new ChatUploads(paths, now);
  cleanups.push(() => uploads.close());
  return { home, paths, get uploads() { return uploads; }, reopen() { uploads.close(); uploads = new ChatUploads(paths, now); } };
}

describe("dated chat uploads", () => {
  it("preserves exact bytes, shares read-only access, and survives reopen", async () => {
    const f = fixture();
    const bytes = Buffer.from('\ufeffitem,count\r\n"eggs, large",12\r\n');
    const [a, b] = await Promise.all([
      f.uploads.save("one", "stock.csv", bytes, "America/New_York"),
      f.uploads.save("two", "stock.csv", Buffer.from([0, 255]), "America/New_York"),
    ]);
    expect(dirname(a.path)).toBe(join(f.paths.root, "uploads", "2026-12-06"));
    expect([a.name, b.name].sort()).toEqual(["stock (2).csv", "stock.csv"]);
    expect(readFileSync(a.path)).toEqual(bytes);
    expect(readFileSync(b.path)).toEqual(Buffer.from([0, 255]));
    expect(lstatSync(a.path).mode & 0o777).toBe(0o600);
    f.reopen();
    const trust = new TrustedDirectories(f.paths, {}, f.uploads);
    // Even a broad chat grant cannot make uploads writable.
    const broad = () => [{ path: f.paths.root, access: "read-write" as const }];
    const own = trust.policy("one", broad);
    expect(own.resolveTrustedPath(a.path)).toBe(a.path);
    expect(readCanvasFile(own, a.path)).toMatchObject({ name: a.name, writable: false });
    expect(() => own.resolveTrustedPath(a.path, "write")).toThrow();
    expect(own.resolveTrustedPath(dirname(a.path))).toBe(dirname(a.path));
    expect(() => own.resolveWritablePath(join(dirname(a.path), "new.csv"))).toThrow();
    const other = trust.policy("unrelated", () => []);
    expect(other.resolveTrustedPath(a.path)).toBe(a.path);
    expect(own.resolveTrustedPath(b.path)).toBe(b.path);
    const root = join(f.paths.root, "uploads");
    expect(other.readRoots()).toContain(root);
    expect(other.writeRoots()).not.toContain(root);
    expect(other.privateUploadPaths?.()).not.toContain(root);
    expect(other.protectedUploadWritePaths?.()).toContain(root);
    expect(trust.snapshot().includedDirectories).toContainEqual({ path: root, access: "read" });
    expect(() => own.resolveTrustedPath(join(f.paths.root, "chat-uploads.sqlite"))).toThrow();
  });

  it("doesn't follow upload-directory or filename symlinks, or reassign a missing indexed path", async () => {
    const { paths, home, uploads } = fixture();
    const root = join(paths.root, "uploads");
    const outside = join(home, "outside");
    mkdirSync(outside, { mode: 0o700 });
    rmSync(root, { recursive: true });
    symlinkSync(outside, root);
    await expect(uploads.save("one", "escape.csv", Buffer.from("not written"), "UTC")).rejects.toThrow(/symbolic link/u);
    rmSync(root);
    const original = await uploads.save("one", "escape.csv", Buffer.alloc(0), "UTC");
    expect(lstatSync(original.path).size).toBe(0);
    const unrelated = join(outside, "original.txt");
    writeFileSync(unrelated, "stay the same");
    renameSync(original.path, join(outside, "moved.csv"));
    symlinkSync(unrelated, original.path);
    expect(uploads.canRead("one", original.path)).toBe(false);
    expect(uploads.canRead("one", unrelated)).toBe(false);
    const policy = new TrustedDirectories(paths, {}, uploads).policy("one", () => [{ path: home, access: "read-write" }]);
    expect(() => policy.resolveTrustedPath(original.path)).toThrow();
    expect(() => readCanvasFile(policy, original.path)).toThrow();
    expect(() => policy.resolveWritablePath(original.path)).toThrow();
    const b = await uploads.save("one", "../escape.csv", Buffer.from("safe"), "UTC");
    expect(basename(b.path)).toBe("escape (2).csv");
    expect(readFileSync(unrelated, "utf8")).toBe("stay the same");
    rmSync(original.path);
    expect((await uploads.save("two", "escape.csv", Buffer.from("new"), "UTC")).name).toBe("escape (3).csv");
  });

  it("bounds filename bytes and upload size", async () => {
    const { uploads } = fixture();
    expect(safeUploadName("C:\\folder\\.zéro?.csv")).toBe("zéro_.csv");
    expect(Buffer.byteLength(safeUploadName(`${"📎".repeat(100)}.csv`))).toBeLessThanOrEqual(180);
    await expect(uploads.save("one", "large", Buffer.alloc(MAX_CHAT_UPLOAD_BYTES + 1), "UTC")).rejects.toThrow("20 MB");
  });
});
