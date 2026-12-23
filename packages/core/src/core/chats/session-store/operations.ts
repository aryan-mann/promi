import type { DatabaseSync } from "node:sqlite";

export function beginChatChange(
  database: DatabaseSync,
  id: string,
  chatId: string,
  rowIdentity: string,
  label: string,
  rebuildJobId?: string,
): void {
  const inserted = database.prepare(`INSERT INTO chat_change_receipts (id, chat_id, row_identity, label, rebuild_job_id)
      SELECT ?, ?, ?, ?, ? WHERE (SELECT count(*) FROM chat_change_receipts) < 128`).run(id, chatId, rowIdentity, label, rebuildJobId ?? null);
  if (inserted.changes !== 1) throw new Error("Too many changes are waiting for confirmation");
}

export function finishChatChange(database: DatabaseSync, id: string, title: string, content: string): void {
  database.prepare("UPDATE chat_change_receipts SET title = ?, content = ? WHERE id = ? AND title IS NULL")
    .run(title, content, id);
}

export function chatChangeReceipts(database: DatabaseSync): { id: string; chatId: string; rowIdentity: string; label: string; rebuildJobId?: string; outcome?: { title: string; content: string } }[] {
  return database.prepare("SELECT id, chat_id, row_identity, label, title, content, rebuild_job_id FROM chat_change_receipts ORDER BY rowid")
    .all().map(row => ({
      id: String(row.id), chatId: String(row.chat_id), rowIdentity: String(row.row_identity), label: String(row.label),
      ...(typeof row.rebuild_job_id === "string" ? { rebuildJobId: row.rebuild_job_id } : {}),
      ...(typeof row.title === "string" && typeof row.content === "string"
        ? { outcome: { title: row.title, content: row.content } } : {}),
    }));
}

export function forgetChatChange(database: DatabaseSync, id: string): void {
  database.prepare("DELETE FROM chat_change_receipts WHERE id = ?").run(id);
}
