import type { DatabaseSync } from "node:sqlite";

/** Test-only: current SessionStore seeds historical fixtures, but old builds never
 * installed this additive role schema. Remove ONLY its known objects before the
 * fixture drops old columns/tables; leave migration SQL and error handling intact.
 * Never use on a live/current database (the epoch rows are security tombstones).
 */
export function stripNativeProductRoleSchemaForLegacyFixture(database: DatabaseSync): void {
  const triggers = [
    "product_role_chats_insert", "product_role_chats_delete", "product_role_chats_update",
    "product_role_threads_insert", "product_role_threads_delete", "product_role_threads_update",
    "product_role_projects_insert", "product_role_projects_delete", "product_role_projects_update",
    "product_role_chat_trust_insert", "product_role_chat_trust_delete", "product_role_chat_trust_update",
    "product_role_nesting_insert", "product_role_nesting_delete", "product_role_nesting_update",
  ];
  for (const name of triggers) database.exec(`DROP TRIGGER IF EXISTS "${name}";`);
  database.exec("DROP TABLE IF EXISTS product_role_epochs;");
}
