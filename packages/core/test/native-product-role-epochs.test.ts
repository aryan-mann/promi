import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { SessionStore } from "../src/core/chats/session-store.js";

// Actual SQLite owner-table tests; not native caller authorization certification.
const close: Array<() => void> = [];
afterEach(() => { for (const fn of close.splice(0).reverse()) fn(); });
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "promi-role-epochs-"));
  close.push(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "store.sqlite");
  const a = SessionStore.load(file), b = SessionStore.load(file);
  close.push(() => a.close(), () => b.close());
  for (const id of ["coordinator", "worker", "other"]) a.upsert({ id, kind: "chat", sessionFile: "", title: id, createdAt: 1, updatedAt: 1 });
  const id = "00000000-0000-4000-8000-000000000001";
  a.createProject({ id, name: "Work", directory: "/tmp/work", coordinatorChatId: "coordinator", createdAt: 1, updatedAt: 1, archived: false });
  a.createThread({ projectId: id, chatId: "worker", name: "review", goal: "Review work", createdAt: 2 });
  return { a, b, id };
}
it("project A -> B -> A changes invalidate both actual coordinator and worker, across connections", () => {
  const { a, b, id } = fixture();
  const coordinator = a.productRoleEpoch("coordinator"), worker = a.productRoleEpoch("worker"), other = a.productRoleEpoch("other");
  b.setProjectArchived(id, true); b.setProjectArchived(id, false);
  expect(a.projectForChat("worker")?.project.archived).toBe(false);
  expect(a.productRoleEpoch("coordinator")).not.toBe(coordinator);
  expect(a.productRoleEpoch("worker")).not.toBe(worker);
  expect(a.productRoleEpoch("other")).toBe(other);
});
it("own resource/title writes, same-role upsert, and unrelated creations do not revoke a source", () => {
  const { a } = fixture(); const stamp = a.productRoleEpoch("worker");
  a.patch("worker", { title: "New title", resources: [{ title: "Link", description: "Live", uri: "https://example.test" }] });
  a.upsert({ ...a.get("worker")!, updatedAt: 2 });
  a.upsert({ id: "new", kind: "chat", sessionFile: "", title: "New", createdAt: 3, updatedAt: 3 });
  expect(a.productRoleEpoch("worker")).toBe(stamp);
});
it("delete/recreate of the SAME durable row identity keeps its revocation tombstone", () => {
  const { a } = fixture(); const row = a.get("other")!, stamp = a.productRoleEpoch("other");
  a.remove("other"); a.upsert(row);
  expect(a.productRoleEpoch("other")).not.toBe(stamp);
});
it("publishes only the explicitly owned model transition at the original SQL role epoch", () => {
  const { a, b, id } = fixture();
  const original = a.productRoleEpoch("worker");
  const owned = a.setModelRefAtRoleEpoch("worker", original, "provider/vision");
  expect(owned).not.toBe(original);
  expect(a.get("worker")?.modelRef).toBe("provider/vision");
  expect(a.productRoleEpoch("worker")).toBe(owned);
  expect(a.setModelRefAtRoleEpoch("worker", owned, "provider/vision")).toBe(owned);
  const before = a.get("worker");
  b.setProjectArchived(id, true); b.setProjectArchived(id, false);
  expect(() => a.setModelRefAtRoleEpoch("worker", owned, "provider/other")).toThrow("Original product role changed");
  expect(a.get("worker")).toEqual(before);
});
