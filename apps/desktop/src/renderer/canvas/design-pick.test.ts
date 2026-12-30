import { messagePreview, type DesignDiscussion } from "@promi/protocol";
import { expect, it } from "vitest";
import { designBatch, readDesignPick } from "./design-pick.js";

const path = "/work/Notes.artifact.tsx";
const commentsFile = "/state/notes/Notes.comments.json";
const location = { boardId: "phone", boardTitle: "Mobile", component: "Header", tag: "h1",
  designId: "title", designTitle: "Notes", elementId: "name", x: 2, y: 3, width: 64, height: 20 };
const anchor = { ...location, text: "My notes", comment: "Try a lighter weight" };
const thread = (): DesignDiscussion => ({
  id: crypto.randomUUID(), anchor, resolved: false, outdated: false,
  messages: [{ author: "user", body: anchor.comment, createdAt: 1 }],
});

it("sends all open IDs once in one reference, without private note bodies or closed threads", () => {
  const open = Array.from({ length: 130 }, thread);
  const old = { ...thread(), outdated: true };
  const closed = { ...thread(), resolved: true };
  const result = { commentsFile, threads: [old, closed, ...open, old] };
  const { count, message, version } = designBatch(path, result);
  expect(count).toBe(131);
  expect(message).toContain(commentsFile);
  expect(message).not.toContain(closed.id);
  expect(message).not.toContain(anchor.comment);
  expect(messagePreview(message!, { search: true })).toBe("131 design comments · Notes.artifact.tsx");
  for (const { id } of [...open, old]) expect(message!.split(id)).toHaveLength(2);
  expect(designBatch(path, { commentsFile, threads: [closed] }).message).toBeUndefined();
  expect(designBatch(path, { commentsFile, threads: Array.from({ length: 1500 }, thread) }).error).toContain("Too many");
  old.messages.push({ author: "user", body: "Another thought", createdAt: 2 });
  expect(designBatch(path, result).version).not.toBe(version);
});

it("keeps legacy element reveals separate from comment references", () => {
  expect(readDesignPick({ source: path, location: JSON.stringify(location), text: anchor.text, comment: anchor.comment })).toEqual(anchor);
  expect(readDesignPick({ source: path, location: "Open design comments (2)", text: "", comment: "" })).toBeUndefined();
});
