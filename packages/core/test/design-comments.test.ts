import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { designCommentsInputSchema, type CanvasTextFileContent } from "@promi/protocol";
import { DesignComments } from "../src/features/review/design-comments.js";

const revision = "b".repeat(64);
const anchor = { boardId: "left", boardTitle: "Overview", component: "Card", tag: "h1", text: "Notes",
  x: 32, y: 64, width: 88, height: 54, comment: "Try a smaller heading" };
const file: CanvasTextFileContent = {
  path: "/project/Test.artifact.tsx", name: "Test.artifact.tsx", revision, writable: false, kind: "text",
  size: 0, content: "", truncated: false, editable: false,
};
const query = { path: file.path, revision };
const create = { ...query, change: { type: "create" as const, anchor } };
const roots: string[] = [];
function setup() {
  const state = mkdtempSync(join(tmpdir(), "design-discussions-"));
  roots.push(state);
  return { store: new DesignComments(state), state };
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it("anchors to the unsaved preview without storing source, and stays current when that version is saved", () => {
  const { state, store } = setup();
  const previewRevision = "a".repeat(64);
  expect(existsSync(store.access(file, query).commentsFile)).toBe(false);
  const { threads, commentsFile } = store.access(file, { ...create, previewRevision });
  expect(threads[0]).toMatchObject({ anchor, outdated: false });
  expect(basename(commentsFile)).toBe("Test.comments.json");
  expect(statSync(commentsFile).mode & 0o777).toBe(0o600);
  expect(existsSync(join(state, "design-reviews.sqlite"))).toBe(false);
  const data = JSON.parse(readFileSync(commentsFile, "utf8"));
  expect(Object.keys(data).sort()).toEqual(["path", "threads", "version"]);
  expect(data.threads[0].revision).toBe(previewRevision);
  expect(data.threads[0].anchor.comment).toBeUndefined();
  expect(store.access(file, query).threads[0]?.outdated).toBe(true);
  expect(store.access(file, { ...query, previewRevision }).threads[0]?.outdated).toBe(false);
  const saved = { ...file, revision: previewRevision };
  expect(store.access(saved, { ...query, revision: saved.revision }).threads[0]?.outdated).toBe(false);
});

it("reads external assistant replies, resolution and reopen across restarts", () => {
  const { state, store } = setup();
  const { threads, commentsFile } = store.access(file, create);
  const id = threads[0]!.id;
  const data = JSON.parse(readFileSync(commentsFile, "utf8"));
  data.threads[0].messages.push({ author: "assistant", body: "Reduced to 32px", createdAt: Date.now() });
  data.threads[0].resolved = true;
  writeFileSync(commentsFile, JSON.stringify(data));
  expect(store.access(file, query).threads[0]).toMatchObject({ resolved: true, messages: [
    { author: "user" }, { author: "assistant", body: "Reduced to 32px" },
  ] });
  const reopened = new DesignComments(state);
  const reply = { ...query, change: { type: "reply" as const, id, body: "Thanks" } };
  expect(() => reopened.access(file, reply)).toThrow(/Reopen/);
  reopened.access(file, { ...query, change: { type: "resolve", id, resolved: false } });
  expect(reopened.access(file, reply).threads[0]?.messages.at(-1)).toMatchObject({ author: "user", body: "Thanks" });
});

it("does not overwrite an invalid, mismatched, locked or redirected comments file", () => {
  const { state, store } = setup();
  const { commentsFile } = store.access(file, create);
  const original = readFileSync(commentsFile, "utf8");
  writeFileSync(commentsFile + ".lock", "");
  expect(() => store.access(file, create)).toThrow(/updated/);
  expect(readFileSync(commentsFile, "utf8")).toBe(original);
  unlinkSync(commentsFile + ".lock");
  for (const invalid of ["{", original.replace(file.path, "/another/path"), original.replace('"user"', '"bogus"')]) {
    writeFileSync(commentsFile, invalid);
    expect(() => store.access(file, create)).toThrow(/invalid/);
    expect(readFileSync(commentsFile, "utf8")).toBe(invalid);
  }
  const other = join(state, "other");
  writeFileSync(other, original);
  unlinkSync(commentsFile);
  symlinkSync(other, commentsFile);
  expect(() => store.access(file, create)).toThrow(/invalid/);
  expect(readFileSync(other, "utf8")).toBe(original);
});

it("imports trial data once for only this file without modifying the old database", () => {
  const { state, store } = setup();
  const name = join(state, "design-reviews.sqlite");
  writeFileSync(name, "", { mode: 0o600 });
  const db = new DatabaseSync(name);
  const id = "b1106aab-96a2-42e6-85b3-62c201278c50";
  const { comment, ...location } = anchor;
  try {
    db.exec("CREATE TABLE design_threads(id,path,revision,anchor,resolved,created_at); CREATE TABLE design_messages(seq,thread_id,author,body,created_at)");
    db.prepare("INSERT INTO design_threads VALUES (?,?,?,?,0,1)").run(id, file.path, revision, JSON.stringify(location));
    db.prepare("INSERT INTO design_messages VALUES (1,?,'user',?,1)").run(id, comment);
  } finally { db.close(); }
  const before = readFileSync(name);
  expect(store.access(file, query).threads).toMatchObject([{ id, anchor }]);
  store.access(file, { ...query, change: { type: "resolve", id, resolved: true } });
  expect(store.access(file, query).threads).toMatchObject([{ id, resolved: true }]);
  expect(readFileSync(name)).toEqual(before);
});

it("uses only the authorized canonical file and never silently reanchors an old revision", () => {
  const { store } = setup();
  const { id } = store.access(file,create).threads[0]!;
  const other = { ...file, path: "/another/Test.artifact.tsx" };
  expect(store.access(other,query).threads).toEqual([]);
  for (const change of [{type:"resolve",id,resolved:true},{type:"reply",id,body:"wrong file"}] as const) {
    expect(() => store.access(other,{ ...query,change })).toThrow(/not found/);
  }
  const changed = { ...file, revision:"c".repeat(64) };
  expect(() => store.access(changed,create)).toThrow(/Refresh/);
  expect(store.access(changed,{ ...query,revision:changed.revision }).threads[0]).toMatchObject({id,outdated:true,resolved:false});
  expect(() => store.access({...file,path:"/project/Test.tsx"},create)).toThrow(/artifact/);
  expect(designCommentsInputSchema.safeParse({...query,change:{type:"reply",id,body:"x",author:"assistant"}}).success).toBe(false);
  expect(designCommentsInputSchema.safeParse({...query,change:{type:"create",anchor:{...anchor,comment:"   "}}}).success).toBe(false);
});
