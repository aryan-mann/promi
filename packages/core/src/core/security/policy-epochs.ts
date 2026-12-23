import type { DatabaseSync } from "node:sqlite";
import { openPrivateSqliteDatabase } from "@promi/runtime/node";

/** Install on the actual product policy DB, not a shadow authority store. Epochs survive
 * delete/recreate and document A→B→A even when a peer resets the public row revision. */
export function installNativePolicyEpochs(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS native_child_policy_epochs (
    kind TEXT NOT NULL, id TEXT NOT NULL, epoch INTEGER NOT NULL,
    PRIMARY KEY(kind,id)
  ) STRICT`);
  const bump = (kind: string, id: string) => `INSERT INTO native_child_policy_epochs(kind,id,epoch) VALUES('${kind}',${id},1)
    ON CONFLICT(kind,id) DO UPDATE SET epoch=epoch+1;`;
  for (const [table, kind, key] of [["security_policy_settings", "global", "id"], ["chat_security_overrides", "chat", "chat_id"]] as const) {
    for (const event of ["INSERT", "DELETE", "UPDATE"] as const) {
      const refs = event === "UPDATE" ? ["OLD", "NEW"] : [event === "INSERT" ? "NEW" : "OLD"];
      db.exec(`CREATE TRIGGER IF NOT EXISTS native_child_${kind}_${event.toLowerCase()} AFTER ${event} ON ${table}
        ${event === "UPDATE" ? `WHEN OLD.${key} IS NOT NEW.${key} OR OLD.revision IS NOT NEW.revision OR OLD.document IS NOT NEW.document` : ""}
        BEGIN ${refs.map(ref => bump(kind, `CAST(${ref}.${key} AS TEXT)`)).join(" ")} END;`);
    }
  }
}
export function nativePolicyStamp(db: DatabaseSync, chatId = ""): string {
  const read = (kind: string, id: string) => {
    const statement = db.prepare("SELECT epoch FROM native_child_policy_epochs WHERE kind=? AND id=?");
    statement.setReadBigInts(true);
    const row = statement.get(kind, id);
    return row ? String(row.epoch) : "0";
  };
  return `${read("global", "1")}:${read("chat", chatId)}`;
}
/** Explicit owned connection for concrete delegated/check owners. PolicyStore uses its
 * existing connection and the same installer/table; no parallel policy engine exists. */
export class NativePolicyEpochs {
  private readonly db: DatabaseSync;
  constructor(databaseFile: string) {
    this.db = openPrivateSqliteDatabase(databaseFile);
    try { installNativePolicyEpochs(this.db); }
    catch (error) { this.db.close(); throw error; }
  }
  stamp(chatId: string): string { return nativePolicyStamp(this.db, chatId); }
  close(): void { this.db.close(); }
}
