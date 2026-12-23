import type { Cursor, Page, Storage, DocumentRecord } from "@earendil-works/pi-durable";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";

/** Read-only export through the supported native Storage API. document() reconstructs
 * actual persisted bases+deltas; this is NOT Harness cache inspection, a shadow store,
 * a commit interceptor, or concatenation of raw SQLite bytes.
 * Current logical state only: retired/historical states need separate coverage. */
export async function exportUntilStorage(storage: Storage) {
  async function all<T>(scan: (cursor: Cursor | undefined) => Promise<Page<T, Cursor>>) {
    const items: T[] = []; let cursor: Cursor | undefined;
    do { const page = await scan(cursor); items.push(...page.items); cursor = page.next; } while (cursor);
    return items;
  }
  const conversations = await all(c => storage.scanConversations({}, 128, c, ctx));
  const tasks = await all(c => storage.scanTasks({}, 128, c, ctx));
  const submissions = await all(c => storage.scanSubmissions({}, 128, c, ctx));
  const scopes: DocumentRecord["scope"][] = [{ kind: "session" },
    ...conversations.map(c => ({ kind: "conversation" as const, conversationId: c.id })),
    ...tasks.map(t => ({ kind: "task" as const, taskId: t.id }))];
  const documents = [];
  for (const scope of scopes) {
    const records = await all(c => storage.scanDocuments({ scope, at: "current" }, 128, c, ctx));
    for (const record of records) {
      const materialized = await storage.document(record.id, "current", ctx);
      if (!materialized) throw new Error("Export lost a persisted document");
      documents.push(materialized);
    }
  }
  const entries = [];
  for (const conversation of conversations) {
    entries.push(...await all(c => storage.scanEntries({ conversationId: conversation.id, order: "ascending" }, 128, c, ctx)));
  }
  return { conversations, tasks, submissions, documents, entries };
}
