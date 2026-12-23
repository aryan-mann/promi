import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { SessionStore } from "../src/core/chats/session-store.js";

it("preserves historical repeating check-ins when opening a v30 database", () => {
  const root = mkdtempSync(join(tmpdir(), "check-in-upgrade-"));
  try {
    const file = join(root, "promi.sqlite");
    const sessions = SessionStore.load(file);
    try {
      sessions.upsert({ id: "chat", kind: "chat", sessionFile: "", title: "Old timer", createdAt: 1, updatedAt: 1 });
    } finally { sessions.close(); }
    const old = new DatabaseSync(file);
    try {
      old.exec(`DROP TABLE deferred_wait_completions;
        ALTER TABLE deferred_waits DROP COLUMN completion_id;
        ALTER TABLE deferred_waits DROP COLUMN poll_json;
        INSERT INTO deferred_waits (id, session_id, due_at, reminder, status, created_at, interval_ms, title)
          VALUES ('timer', 'chat', 10000, 'Repeat context', 'pending', 1, 300000, 'Existing check-in');
        PRAGMA user_version = 30;`);
    } finally { old.close(); }
    SessionStore.load(file).close();
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      expect(db.prepare("SELECT * FROM deferred_waits").all()).toMatchObject([{
        id: "timer", session_id: "chat", due_at: 10000, reminder: "Repeat context", status: "pending",
        title: "Existing check-in", interval_ms: 300000, poll_json: null, completion_id: null,
      }]);
      expect(db.prepare("SELECT * FROM deferred_wait_completions").all()).toEqual([]);
    } finally { db.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
