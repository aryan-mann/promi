import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { chatInfoSchema, type ChatInfo } from "@promi/protocol";
import { productRoleEpoch as readProductRoleEpoch } from "../../system/product-tools/role-epochs.js";
import type { SessionStore } from "./index.js";
import type { StoreState } from "./metadata.js";
import { storedSessionSchema, storedSurfaceSchema } from "./stored-session.js";
import type { StoredSession, StoredSessionInput } from "./types.js";

export function productRoleEpoch(
  state: StoreState,
  store: Pick<SessionStore, "projectForChat">,
  id: string,
): string {
  return readProductRoleEpoch(state.database, id, store.projectForChat(id)?.project.id);
}

export function setModelRefAtRoleEpoch(
  state: StoreState,
  store: Pick<SessionStore, "get" | "productRoleEpoch">,
  id: string,
  expected: string,
  modelRef: string,
): string {
  let nextEpoch: string | undefined;
  state.write(database => {
    if (store.productRoleEpoch(id) !== expected) throw new Error("Original product role changed before model publication");
    const current = store.get(id);
    if (!current) throw new Error("Original product identity is unavailable");
    const next = storedSessionSchema.parse({ ...current, modelRef });
    database.prepare("UPDATE chats SET model_ref = ? WHERE id = ?").run(next.modelRef ?? null, id);
    nextEpoch = store.productRoleEpoch(id);
  }, { sessionId: id });
  if (nextEpoch === undefined) throw new Error("Model publication did not complete");
  return nextEpoch;
}

export type SurfaceLink = Omit<NonNullable<StoredSession["surface"]>, "targetLabel"> & { title: string };

const linkSchema = storedSurfaceSchema.omit({ targetLabel: true }).extend({
  title: storedSurfaceSchema.shape.targetLabel,
});

/** The writer lock covers lookup, identity check and publication of both rows. The
 * title is only a seed; linking an existing surface never rewrites user metadata. */
export function linkSurface(state: StoreState, input: SurfaceLink): StoredSession {
  const parsed = linkSchema.safeParse(input);
  if (!parsed.success) throw new Error("Invalid virtual chat link");
  const { provider, page, reference, source, title } = parsed.data;
  let id: string | undefined;
  state.write(database => {
    const existing = database.prepare(`SELECT chat_id, source = ? AS same_source FROM chat_surfaces
      WHERE provider = ? AND page = ? AND reference = ?`).get(source, provider, page, reference);
    if (existing) {
      if (!existing.same_source) throw new Error("This chat belongs to a different plugin source");
      state.refreshIfChanged();
      const row = typeof existing.chat_id === "string" && state.sessionsById.get(existing.chat_id);
      if (!row || !row.surface) throw new Error("Invalid stored virtual chat");
      id = row.id;
      if (row.archived) database.prepare("UPDATE chats SET archived = 0 WHERE id = ?").run(id);
      return;
    }
    id = `v:${randomUUID()}`;
    const now = Date.now();
    database.prepare(`INSERT INTO chats
      (id, kind, session_file, title, created_at, updated_at, last_message_at, archived, pinned)
      VALUES (?, 'chat', '', ?, ?, ?, ?, 0, 0)`).run(id, title, now, now, now);
    database.prepare(`INSERT INTO chat_surfaces (chat_id, provider, page, reference, source, target_label)
      VALUES (?, ?, ?, ?, ?, ?)`).run(id, provider, page, reference, source, title);
  });
  const stored = id === undefined ? undefined : state.sessionsById.get(id);
  const binding = stored?.surface;
  if (!stored || !binding || binding.provider !== provider || binding.page !== page ||
      binding.reference !== reference || binding.source !== source) throw new Error("Could not load linked chat");
  return stored;
}

export function upsert(state: StoreState, input: StoredSessionInput): StoredSession {
  if (input.surface || input.id.startsWith("v:")) throw new Error("Use linkSurface to link a virtual chat");
  const session = storedSessionSchema.parse(input);
  state.write((database) => writeSession(database, session));
  const stored = state.sessionsById.get(session.id);
  if (!stored) throw new Error(`Could not persist chat ${session.id}`);
  return stored;
}

export function patch(
  state: StoreState,
  id: string,
  changes: Partial<Omit<StoredSession, "id">>,
): StoredSession | undefined {
  state.write((database) => {
    const current = state.sessionsById.get(id);
    if (!current) return;
    if (hasOwn(changes, "surface")) throw new Error("A chat’s plugin link cannot be changed");
    const next = storedSessionSchema.parse({ ...current, ...changes, id });
    const columns: string[] = [];
    const values: Array<string | number | null> = [];
    const set = (column: string, value: string | number | null): void => {
      columns.push(`${column} = ?`);
      values.push(value);
    };
    if (hasOwn(changes, "sessionFile")) set("session_file", next.sessionFile);
    if (hasOwn(changes, "cwd")) set("cwd", next.cwd ?? null);
    if (hasOwn(changes, "title")) set("title", next.title);
    if (hasOwn(changes, "userManagedTitle")) {
      set("user_managed_title", next.userManagedTitle ? 1 : 0);
    }
    if (hasOwn(changes, "emoji")) {
      set("emoji", next.emoji?.value ?? null);
      set("emoji_set_by", next.emoji?.setBy ?? null);
    }
    if (hasOwn(changes, "kind")) set("kind", next.kind);
    if (hasOwn(changes, "createdAt")) set("created_at", next.createdAt);
    if (hasOwn(changes, "updatedAt")) set("updated_at", next.updatedAt);
    if (hasOwn(changes, "lastMessageAt")) set("last_message_at", next.lastMessageAt);
    if (hasOwn(changes, "messageCount")) set("message_count", next.messageCount);
    if (hasOwn(changes, "lastCompletedAt")) set("last_completed_at", next.lastCompletedAt ?? null);
    if (hasOwn(changes, "lastNotificationAt")) set("last_notification_at", next.lastNotificationAt ?? null);
    if (hasOwn(changes, "lastViewedAt")) set("last_viewed_at", next.lastViewedAt ?? null);
    if (hasOwn(changes, "importSource")) set("import_source", next.importSource ?? null);
    if (hasOwn(changes, "modelRef")) set("model_ref", next.modelRef ?? null);
    if (hasOwn(changes, "archived")) set("archived", next.archived ? 1 : 0);
    if (hasOwn(changes, "pinned")) set("pinned", next.pinned ? 1 : 0);
    if (hasOwn(changes, "snoozedTill")) set("snoozed_till", next.snoozedTill ?? null);
    if (hasOwn(changes, "snoozeSetBy")) set("snooze_set_by", next.snoozeSetBy ?? null);
    if (hasOwn(changes, "displayMode")) set("display_mode", next.displayMode ?? null);
    if (hasOwn(changes, "temporary")) set("temporary", next.temporary ? 1 : 0);
    if (columns.length > 0) {
      database.prepare(`UPDATE chats SET ${columns.join(", ")} WHERE id = ?`)
        .run(...values, id);
    }
    if (hasOwn(changes, "visibility") || hasOwn(changes, "visibilitySetBy")) writeVisibility(database, next);
    if (hasOwn(changes, "infos")) replaceChatInfos(database, next);
    if (hasOwn(changes, "tags")) replaceChatTags(database, next);
    if (hasOwn(changes, "trustedDirectories")) replaceChatDirectories(database, next);
    if (hasOwn(changes, "resources")) replaceChatResources(database, next);
    if (hasOwn(changes, "unreadCount") || hasOwn(changes, "firstUnreadAt")) writeUnreadReplies(database, next);
    if (hasOwn(changes, "parentRelation") || hasOwn(changes, "archivedByChatId")) writeSubthread(database, next);
  }, { sessionId: id });
  return state.sessionsById.get(id);
}

export function setArchived(
  state: StoreState,
  store: Pick<SessionStore, "get">,
  id: string,
  archived: boolean,
): StoredSession[] {
  if (!store.get(id)) return [];
  const changed = new Set<string>();
  state.write((database) => {
    database.prepare("DELETE FROM worker_archive_receipts WHERE chat_id = ?").run(id);
    const own = database.prepare("UPDATE chats SET archived = ? WHERE id = ? AND archived <> ?")
      .run(archived ? 1 : 0, id, archived ? 1 : 0);
    if (Number(own.changes) > 0) changed.add(id);
    // The chat's own state is now the user's choice, not a side effect of its parent.
    database.prepare("UPDATE chat_subthreads SET archived_by_chat_id = NULL WHERE chat_id = ?").run(id);
    for (const descendant of nestedDescendants(database, id)) {
      if (archived) {
        const result = database.prepare("UPDATE chats SET archived = 1 WHERE id = ? AND archived = 0").run(descendant);
        if (Number(result.changes) === 0) continue;
        database.prepare("UPDATE chat_subthreads SET archived_by_chat_id = ? WHERE chat_id = ?").run(id, descendant);
        changed.add(descendant);
      } else {
        const owner = database.prepare("SELECT archived_by_chat_id FROM chat_subthreads WHERE chat_id = ?")
          .get(descendant) as { archived_by_chat_id: string | null } | undefined;
        if (owner?.archived_by_chat_id !== id) continue;
        database.prepare("UPDATE chats SET archived = 0 WHERE id = ?").run(descendant);
        database.prepare("UPDATE chat_subthreads SET archived_by_chat_id = NULL WHERE chat_id = ?").run(descendant);
        changed.add(descendant);
      }
    }
  });
  return [...state.sessionsById.values()].filter((session) => changed.has(session.id));
}

export function clearDisplayModes(state: StoreState): number {
  let cleared = 0;
  state.write((database) => {
    cleared = Number(
      database.prepare("UPDATE chats SET display_mode = NULL WHERE display_mode IS NOT NULL").run().changes,
    );
  });
  return cleared;
}

export function appendInfo(
  store: Pick<SessionStore, "get" | "patch">,
  id: string,
  info: Omit<ChatInfo, "createdAt">,
  createdAt: number,
): StoredSession | undefined {
  const current = store.get(id);
  if (!current) return undefined;
  const next = chatInfoSchema.parse({ ...info, createdAt });
  return store.patch(id, {
    title: next.title,
    infos: [...current.infos, next],
    updatedAt: Math.max(current.updatedAt, createdAt),
  });
}

export function reserveForkNumber(state: StoreState, parentChatId: string): number {
  let number: number | undefined;
  state.write((database) => {
    const row = database.prepare(`
        INSERT INTO chat_fork_counters (parent_chat_id, next_number)
        VALUES (?, 2)
        ON CONFLICT(parent_chat_id) DO UPDATE SET
          next_number = chat_fork_counters.next_number + 1
        RETURNING next_number - 1 AS number
      `).get(parentChatId) as { number: number } | undefined;
    number = row?.number;
  }, "none");
  if (number === undefined) throw new Error("Could not reserve a chat fork number");
  return number;
}

export function appendModelInfo(
  store: Pick<SessionStore, "appendInfo" | "get">,
  id: string,
  info: Omit<ChatInfo, "createdAt">,
  createdAt: number,
): StoredSession | undefined {
  const current = store.get(id);
  if (!current) return undefined;
  return store.appendInfo(id, {
    ...info,
    title: current.userManagedTitle ? current.title : info.title,
  }, createdAt);
}

export function remove(state: StoreState, id: string): void {
  state.write((database) => {
    database.prepare("DELETE FROM chats WHERE id = ?").run(id);
  });
}

function writeSession(database: DatabaseSync, chat: StoredSession): void {
  for (const tagId of chat.tags) {
    if (!database.prepare("SELECT 1 FROM tags WHERE id = ?").get(tagId)) {
      throw new Error("Chat metadata references an unknown tag");
    }
  }
  database.prepare(`
    INSERT INTO chats (
      id, session_file, cwd, title, user_managed_title, kind, created_at, updated_at,
      last_message_at, message_count, last_completed_at, last_notification_at, last_viewed_at,
      import_source, model_ref, archived, pinned, snoozed_till, temporary, parent_chat_id, emoji, emoji_set_by,
      display_mode, snooze_set_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      session_file = excluded.session_file,
      cwd = excluded.cwd,
      title = excluded.title,
      user_managed_title = excluded.user_managed_title,
      kind = excluded.kind,
      created_at = excluded.created_at,
      updated_at = excluded.updated_at,
      last_message_at = excluded.last_message_at,
      message_count = excluded.message_count,
      last_completed_at = excluded.last_completed_at,
      last_notification_at = excluded.last_notification_at,
      last_viewed_at = excluded.last_viewed_at,
      import_source = excluded.import_source,
      model_ref = excluded.model_ref,
      archived = excluded.archived,
      pinned = excluded.pinned,
      snoozed_till = excluded.snoozed_till,
      temporary = excluded.temporary,
      emoji = excluded.emoji,
      emoji_set_by = excluded.emoji_set_by,
      display_mode = excluded.display_mode,
      snooze_set_by = excluded.snooze_set_by
  `).run(
    chat.id,
    chat.sessionFile,
    chat.cwd ?? null,
    chat.title,
    chat.userManagedTitle ? 1 : 0,
    chat.kind,
    chat.createdAt,
    chat.updatedAt,
    chat.lastMessageAt,
    chat.messageCount,
    chat.lastCompletedAt ?? null,
    chat.lastNotificationAt ?? null,
    chat.lastViewedAt ?? null,
    chat.importSource ?? null,
    chat.modelRef ?? null,
    chat.archived ? 1 : 0,
    chat.pinned ? 1 : 0,
    chat.snoozedTill ?? null,
    chat.temporary ? 1 : 0,
    chat.parentChatId ?? null,
    chat.emoji?.value ?? null,
    chat.emoji?.setBy ?? null,
    chat.displayMode ?? null,
    chat.snoozeSetBy ?? null,
  );

  replaceChatInfos(database, chat);
  replaceChatTags(database, chat);
  replaceChatDirectories(database, chat);
  replaceChatResources(database, chat);
  writeSubthread(database, chat);
  writeVisibility(database, chat);
}

function writeVisibility(database: DatabaseSync, chat: StoredSession): void {
  if (!chat.visibility && !chat.visibilitySetBy) {
    database.prepare("DELETE FROM chat_visibility WHERE chat_id = ?").run(chat.id);
    return;
  }
  if (!chat.visibility || !chat.visibilitySetBy) throw new Error("Incomplete chat visibility choice");
  database.prepare(`INSERT INTO chat_visibility (chat_id, visibility, set_by) VALUES (?, ?, ?)
    ON CONFLICT(chat_id) DO UPDATE SET visibility = excluded.visibility, set_by = excluded.set_by`)
    .run(chat.id, chat.visibility, chat.visibilitySetBy);
}

function replaceChatInfos(database: DatabaseSync, chat: StoredSession): void {
  database.prepare("DELETE FROM chat_infos WHERE chat_id = ?").run(chat.id);
  const insert = database.prepare(`
    INSERT INTO chat_infos (chat_id, position, title, description, created_at)
    VALUES (?, ?, ?, ?, ?)
  `);
  chat.infos.forEach((info, position) => {
    insert.run(chat.id, position, info.title, info.description, info.createdAt);
  });
}

function replaceChatTags(database: DatabaseSync, chat: StoredSession): void {
  for (const tagId of chat.tags) {
    if (!database.prepare("SELECT 1 FROM tags WHERE id = ?").get(tagId)) {
      throw new Error("Chat metadata references an unknown tag");
    }
  }
  database.prepare("DELETE FROM chat_tags WHERE chat_id = ?").run(chat.id);
  const insert = database.prepare(
    "INSERT INTO chat_tags (chat_id, tag_id, position) VALUES (?, ?, ?)",
  );
  chat.tags.forEach((tagId, position) => insert.run(chat.id, tagId, position));
}

export function replaceChatDirectories(database: DatabaseSync, chat: StoredSession): void {
  database.prepare("DELETE FROM chat_trusted_directories WHERE chat_id = ?").run(chat.id);
  const insert = database.prepare(`
    INSERT INTO chat_trusted_directories (chat_id, position, path, access)
    VALUES (?, ?, ?, ?)
  `);
  chat.trustedDirectories.forEach((directory, position) => {
    insert.run(chat.id, position, directory.path, directory.access);
  });
}

function replaceChatResources(database: DatabaseSync, chat: StoredSession): void {
  database.prepare("DELETE FROM chat_resources WHERE chat_id = ?").run(chat.id);
  const insert = database.prepare(`
    INSERT INTO chat_resources (chat_id, position, title, description, uri)
    VALUES (?, ?, ?, ?, ?)
  `);
  chat.resources.forEach((resource, position) => {
    insert.run(chat.id, position, resource.title, resource.description, resource.uri);
  });
}

function writeSubthread(database: DatabaseSync, chat: StoredSession): void {
  if (chat.parentRelation === undefined || chat.parentChatId === undefined) {
    database.prepare("DELETE FROM chat_subthreads WHERE chat_id = ?").run(chat.id);
    return;
  }
  database.prepare(`INSERT INTO chat_subthreads (chat_id, relation, archived_by_chat_id) VALUES (?, ?, ?)
    ON CONFLICT(chat_id) DO UPDATE SET relation = excluded.relation, archived_by_chat_id = excluded.archived_by_chat_id`)
    .run(chat.id, chat.parentRelation, chat.archivedByChatId ?? null);
}

/** Every chat nested beneath `id` at any depth; the visited set guards against a cycle. */
function nestedDescendants(database: DatabaseSync, id: string): string[] {
  const children = database.prepare(`SELECT c.id FROM chats c JOIN chat_subthreads s ON s.chat_id = c.id
    WHERE c.parent_chat_id = ? ORDER BY c.created_at, c.id`);
  const seen = new Set([id]);
  const result: string[] = [];
  const queue = [id];
  for (let parent = queue.shift(); parent !== undefined; parent = queue.shift()) {
    for (const row of children.all(parent) as Array<{ id: string }>) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      result.push(row.id);
      queue.push(row.id);
    }
  }
  return result;
}

function writeUnreadReplies(database: DatabaseSync, chat: StoredSession): void {
  if (chat.unreadCount === undefined) {
    database.prepare("DELETE FROM chat_unread_replies WHERE chat_id = ?").run(chat.id);
    return;
  }
  database.prepare(`INSERT INTO chat_unread_replies (chat_id, count, first_unread_at) VALUES (?, ?, ?)
    ON CONFLICT(chat_id) DO UPDATE SET count = excluded.count, first_unread_at = excluded.first_unread_at`)
    .run(chat.id, chat.unreadCount, chat.firstUnreadAt ?? chat.lastCompletedAt ?? chat.lastMessageAt);
}

function hasOwn(value: object, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}
