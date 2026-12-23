import type { DatabaseSync } from "node:sqlite";

/** Additive per-identity tombstones for product roles and per-chat trust rows, not
 * native task ancestry, plugin registration, global policy or frozen workspace grants.
 * Never substitute this stamp for any of those owners' admission proofs. */
export function installProductRoleEpochs(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS product_role_epochs (
    kind TEXT NOT NULL, id TEXT NOT NULL, epoch INTEGER NOT NULL,
    PRIMARY KEY(kind, id)
  ) STRICT`);
  const bump = (kind: string, id: string) => `INSERT INTO product_role_epochs(kind,id,epoch)
    VALUES ('${kind}',${id},1) ON CONFLICT(kind,id) DO UPDATE SET epoch=epoch+1;`;
  // Changes to titles, resource links, activity/unread state and unrelated chat
  // creation are intentionally NOT authority changes for an existing caller.
  const fields = ["kind", "created_at", "session_file", "cwd", "temporary", "archived", "parent_chat_id", "model_ref"];
  db.exec(`CREATE TRIGGER IF NOT EXISTS product_role_chats_insert AFTER INSERT ON chats BEGIN ${bump("chat", "NEW.id")} END;
    CREATE TRIGGER IF NOT EXISTS product_role_chats_delete AFTER DELETE ON chats BEGIN ${bump("chat", "OLD.id")} END;
    CREATE TRIGGER IF NOT EXISTS product_role_chats_update AFTER UPDATE OF ${fields.join(",")} ON chats
    WHEN ${fields.map(f => `OLD.${f} IS NOT NEW.${f}`).join(" OR ")}
    BEGIN ${bump("chat", "OLD.id")} END;`);
  // Project membership lives in actual SQLite owner tables. Both sides of a move
  // are bumped. No snapshot taken after an awaited UI can erase an ABA transition.
  for (const event of ["INSERT", "DELETE", "UPDATE"] as const) {
    const refs = event === "UPDATE" ? ["OLD", "NEW"] : [event === "INSERT" ? "NEW" : "OLD"];
    db.exec(`CREATE TRIGGER IF NOT EXISTS product_role_threads_${event.toLowerCase()} AFTER ${event} ON project_threads
      ${event === "UPDATE" ? "WHEN OLD.chat_id IS NOT NEW.chat_id OR OLD.project_id IS NOT NEW.project_id" : ""}
      BEGIN ${refs.map(ref => bump("chat", `${ref}.chat_id`)).join(" ")} END;`);
    db.exec(`CREATE TRIGGER IF NOT EXISTS product_role_projects_${event.toLowerCase()} AFTER ${event} ON projects
      ${event === "UPDATE" ? "WHEN OLD.directory IS NOT NEW.directory OR OLD.coordinator_chat_id IS NOT NEW.coordinator_chat_id OR OLD.archived IS NOT NEW.archived" : ""}
      BEGIN ${refs.flatMap(ref => [bump("project", `${ref}.id`), bump("chat", `${ref}.coordinator_chat_id`)]).join(" ")} END;`);
    db.exec(`CREATE TRIGGER IF NOT EXISTS product_role_chat_trust_${event.toLowerCase()} AFTER ${event} ON chat_trusted_directories
      ${event === "UPDATE" ? "WHEN OLD.chat_id IS NOT NEW.chat_id OR OLD.path IS NOT NEW.path OR OLD.access IS NOT NEW.access" : ""}
      BEGIN ${refs.map(ref => bump("chat", `${ref}.chat_id`)).join(" ")} END;`);
    db.exec(`CREATE TRIGGER IF NOT EXISTS product_role_nesting_${event.toLowerCase()} AFTER ${event} ON chat_subthreads
      ${event === "UPDATE" ? "WHEN OLD.chat_id IS NOT NEW.chat_id OR OLD.relation IS NOT NEW.relation OR OLD.archived_by_chat_id IS NOT NEW.archived_by_chat_id" : ""}
      BEGIN ${refs.map(ref => bump("chat", `${ref}.chat_id`)).join(" ")} END;`);
  }
}

export function productRoleEpoch(db: DatabaseSync, chatId: string, projectId?: string): string {
  const read = (kind: string, id: string) => {
    const statement = db.prepare("SELECT epoch FROM product_role_epochs WHERE kind=? AND id=?");
    statement.setReadBigInts(true);
    const row = statement.get(kind, id);
    return row ? String(row.epoch) : "0";
  };
  return `${read("chat", chatId)}:${projectId === undefined ? "-" : read("project", projectId)}`;
}
