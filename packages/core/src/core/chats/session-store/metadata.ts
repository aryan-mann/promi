import { isUtf8 } from "node:buffer";
import type { DatabaseSync } from "node:sqlite";
import {
  chatInfoSchema,
  chatResourceSchema,
  chatTagDefinitionSchema,
  MAX_CHAT_RESOURCES,
  type ChatInfo,
  type ChatMetadata,
  type ChatResource,
  type ChatTagDefinition,
} from "@promi/protocol";
import { readDataVersion } from "./schema.js";
import { reportSkippedSession, storedSessionSchema } from "./stored-session.js";
import type {
  ChatInfoRow,
  ChatResourceRow,
  ChatRow,
  ChatTagRow,
  StoredSession,
  StoreSnapshot,
  SubthreadRow,
  TagRow,
  TrustedDirectoryRow,
  UnreadRepliesRow,
} from "./types.js";

/** The cache and transaction state belong to one open database connection. */
export class StoreState {
  // Map iteration preserves the database scan order, including ties in list().
  sessionsById: Map<string, StoredSession>;
  tags: ChatTagDefinition[];

  constructor(
    private readonly databaseFile: string,
    readonly database: DatabaseSync,
    sessions: StoredSession[],
    tags: ChatTagDefinition[],
    private dataVersion: number,
  ) {
    this.sessionsById = new Map(sessions.map(session => [session.id, session]));
    this.tags = tags;
  }

  refreshIfChanged(force = false): void {
    const version = readDataVersion(this.database);
    if (!force && version === this.dataVersion) return;
    const snapshot = readDatabase(this.database, this.databaseFile);
    this.sessionsById = new Map(snapshot.sessions.map(session => [session.id, session]));
    this.tags = snapshot.tags;
    this.dataVersion = version;
  }

  write(
    mutation: (database: DatabaseSync) => void,
    cache: "all" | "none" | { sessionId: string } = "all",
  ): void {
    this.database.exec("BEGIN IMMEDIATE");
    let updatedSession: StoredSession | undefined;
    try {
      // Take the writer lock before checking the cache used by the mutation. Do not absorb a
      // later external commit by sampling data_version after applying the one-chat update.
      if (typeof cache === "object") this.refreshIfChanged();
      mutation(this.database);
      if (typeof cache === "object" && this.sessionsById.has(cache.sessionId)) {
        [updatedSession] = readSessions(
          this.database, this.databaseFile, new Set(this.tags.map(tag => tag.id)), cache.sessionId,
        );
      }
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
    if (cache === "all") this.refreshIfChanged(true);
    else if (typeof cache === "object") {
      if (updatedSession) this.sessionsById.set(cache.sessionId, updatedSession);
      else this.sessionsById.delete(cache.sessionId);
    }
  }
}

export function readDatabase(database: DatabaseSync, file: string): StoreSnapshot {
  const tags = (database.prepare(
    "SELECT id, name, description, color FROM tags ORDER BY position",
  ).all() as unknown as TagRow[]).flatMap((row, index) => {
    const parsed = chatTagDefinitionSchema.safeParse({
      id: row.id,
      name: row.name,
      ...(row.description ? { description: row.description } : {}),
      color: row.color,
    });
    if (parsed.success) return [parsed.data];
    process.stderr.write(`Skipped invalid tag definition ${index} in ${file}\n`);
    return [];
  });
  const knownTagIds = new Set(tags.map((tag) => tag.id));
  return { sessions: readSessions(database, file, knownTagIds), tags };
}

/** Read the same projection for a full reload or one chat's indexed rows. */
function readSessions(
  database: DatabaseSync,
  file: string,
  knownTagIds: ReadonlySet<string>,
  sessionId?: string,
): StoredSession[] {
  const args = sessionId === undefined ? [] : [sessionId];
  const relatedFilter = sessionId === undefined ? "" : "WHERE chat_id = ?";
  const chatFilter = sessionId === undefined ? "" : "WHERE id = ?";

  const infos = new Map<string, ChatInfo[]>();
  for (const row of database.prepare(
    `SELECT chat_id, title, description, created_at FROM chat_infos ${relatedFilter} ORDER BY chat_id, position`,
  ).all(...args) as unknown as ChatInfoRow[]) {
    const parsed = chatInfoSchema.safeParse({
      title: row.title,
      description: row.description,
      createdAt: row.created_at,
    });
    if (parsed.success) appendGrouped(infos, row.chat_id, parsed.data);
  }

  const chatTags = new Map<string, string[]>();
  for (const row of database.prepare(
    `SELECT chat_id, tag_id FROM chat_tags ${relatedFilter} ORDER BY chat_id, position`,
  ).all(...args) as unknown as ChatTagRow[]) {
    if (knownTagIds.has(row.tag_id)) appendGrouped(chatTags, row.chat_id, row.tag_id);
  }

  const trustedDirectories = new Map<string, Array<{ path: string; access: string }>>();
  for (const row of database.prepare(
    `SELECT chat_id, path, access FROM chat_trusted_directories ${relatedFilter} ORDER BY chat_id, position`,
  ).all(...args) as unknown as TrustedDirectoryRow[]) {
    appendGrouped(trustedDirectories, row.chat_id, { path: row.path, access: row.access });
  }

  const resources = new Map<string, ChatResource[]>();
  for (const row of database.prepare(
    `SELECT chat_id, title, description, uri FROM chat_resources ${relatedFilter} ORDER BY chat_id, position`,
  ).all(...args) as unknown as ChatResourceRow[]) {
    // An externally written row that no longer validates is dropped instead of hiding its chat.
    const parsed = chatResourceSchema.safeParse({ title: row.title, description: row.description, uri: row.uri });
    const current = resources.get(row.chat_id) ?? [];
    if (parsed.success && current.length < MAX_CHAT_RESOURCES && !current.some((item) => item.uri === parsed.data.uri)) {
      appendGrouped(resources, row.chat_id, parsed.data);
    }
  }

  const unread = new Map<string, { count: number; firstAt: number }>();
  for (const row of database.prepare(
    `SELECT chat_id, count, first_unread_at FROM chat_unread_replies ${relatedFilter}`,
  ).all(...args) as unknown as UnreadRepliesRow[]) {
    unread.set(row.chat_id, { count: row.count, firstAt: row.first_unread_at });
  }

  const subthreads = new Map<string, SubthreadRow>();
  for (const row of database.prepare(
    `SELECT chat_id, relation, archived_by_chat_id FROM chat_subthreads ${relatedFilter}`,
  ).all(...args) as unknown as SubthreadRow[]) {
    subthreads.set(row.chat_id, row);
  }

  const rows = database.prepare(`
    SELECT id, session_file, cwd, title, user_managed_title, kind, created_at, updated_at,
      last_message_at, message_count, last_completed_at, last_notification_at, last_viewed_at,
      import_source, model_ref, archived, pinned, snoozed_till, temporary, parent_chat_id, emoji, emoji_set_by,
      display_mode, snooze_set_by, v.visibility, v.set_by AS visibility_set_by,
      s.chat_id AS surface_id, s.provider, s.page, s.target_label, CAST(s.reference AS BLOB) AS reference, s.source,
      EXISTS(SELECT 1 FROM automation_chat_origins WHERE session_id = chats.id) AS automation_run
    FROM chats LEFT JOIN chat_visibility v ON v.chat_id = chats.id
      LEFT JOIN chat_surfaces s ON s.chat_id = chats.id ${chatFilter}
  `).all(...args) as unknown as ChatRow[];
  return rows.flatMap((row, index) => {
    const replies = unread.get(row.id);
    const subthread = row.parent_chat_id === null ? undefined : subthreads.get(row.id);
    const parsed = storedSessionSchema.safeParse({
      id: row.id,
      sessionFile: row.session_file,
      ...(row.surface_id === null ? {} : { surface: {
        provider: row.provider, page: row.page, source: row.source, targetLabel: row.target_label,
        // Reject damaged bytes instead of resolving a truncated or replacement-character reference.
        reference: row.reference && isUtf8(row.reference) ? Buffer.from(row.reference).toString("utf8") : undefined,
      } }),
      ...(row.cwd === null ? {} : { cwd: row.cwd }),
      title: row.title,
      userManagedTitle: row.user_managed_title === 1,
      infos: infos.get(row.id) ?? [],
      kind: row.kind,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      lastMessageAt: row.last_message_at,
      messageCount: row.message_count,
      ...(row.last_completed_at === null ? {} : { lastCompletedAt: row.last_completed_at }),
      ...(row.last_notification_at === null ? {} : { lastNotificationAt: row.last_notification_at }),
      ...(row.last_viewed_at === null ? {} : { lastViewedAt: row.last_viewed_at }),
      ...(row.import_source === null ? {} : { importSource: row.import_source }),
      ...(row.model_ref === null ? {} : { modelRef: row.model_ref }),
      archived: row.archived === 1,
      pinned: row.pinned === 1,
      ...(row.automation_run === 1 ? { automationRun: true } : {}),
      ...(row.visibility === null ? {} : { visibility: row.visibility, visibilitySetBy: row.visibility_set_by }),
      ...(row.snoozed_till === null ? {} : { snoozedTill: row.snoozed_till }),
      ...(row.snoozed_till === null || row.snooze_set_by === null ? {} : { snoozeSetBy: row.snooze_set_by }),
      temporary: row.temporary === 1,
      ...(row.parent_chat_id === null ? {} : { parentChatId: row.parent_chat_id }),
      ...(subthread ? {
        parentRelation: subthread.relation,
        ...(subthread.archived_by_chat_id === null ? {} : { archivedByChatId: subthread.archived_by_chat_id }),
      } : {}),
      ...(row.emoji_set_by === null ? {} : { emoji: { value: row.emoji, setBy: row.emoji_set_by } }),
      ...(row.display_mode === null ? {} : { displayMode: row.display_mode }),
      tags: chatTags.get(row.id) ?? [],
      trustedDirectories: trustedDirectories.get(row.id) ?? [],
      resources: resources.get(row.id) ?? [],
      ...(replies ? { unreadCount: replies.count, firstUnreadAt: replies.firstAt } : {}),
    });
    if (parsed.success) return [parsed.data];
    reportSkippedSession(file, index);
    return [];
  });
}

function appendGrouped<T>(map: Map<string, T[]>, key: string, value: T): void {
  const existing = map.get(key);
  if (existing) existing.push(value);
  else map.set(key, [value]);
}

export function toProductMetadata(session: StoredSession): ChatMetadata {
  const info = session.infos.at(-1);
  return {
    id: session.id,
    title: info?.title ?? session.title,
    ...(info?.description ? { description: info.description } : {}),
    kind: session.kind,
    ...(session.surface ? { surface: { provider: session.surface.provider, page: session.surface.page } } : {}),
    ...(session.parentChatId ? { parentChatId: session.parentChatId } : {}),
    ...(session.parentChatId && session.parentRelation ? { parentRelation: session.parentRelation } : {}),
    ...(session.emoji ? { emoji: { ...session.emoji } } : {}),
    // Retained on disk for historical readers; no longer part of active chat organization.
    tags: [],
    archived: session.archived,
    ...(session.automationRun ? { automationRun: true } : {}),
    ...(session.pinned ? { pinned: true } : {}),
    ...(session.visibility ? { visibility: session.visibility, visibilitySetBy: session.visibilitySetBy } : {}),
    ...(session.snoozedTill === undefined ? {} : { snoozedTill: session.snoozedTill }),
    ...(session.snoozedTill !== undefined && session.snoozeSetBy ? { snoozeSetBy: session.snoozeSetBy } : {}),
    ...(session.displayMode ? { displayMode: session.displayMode } : {}),
    trustedDirectories: session.trustedDirectories.map((directory) => ({ ...directory })),
    ...(session.resources.length > 0
      ? { resources: session.resources.map((resource) => ({ ...resource })) }
      : {}),
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    lastMessageAt: session.lastMessageAt,
    messageCount: session.messageCount,
    ...(session.lastCompletedAt === undefined
      ? {}
      : { lastCompletedAt: session.lastCompletedAt }),
    ...(session.unreadCount
      ? { unreadCount: session.unreadCount, ...(session.firstUnreadAt === undefined ? {} : { firstUnreadAt: session.firstUnreadAt }) }
      : {}),
    needsAttention:
      session.unreadCount !== undefined ||
      Math.max(session.lastCompletedAt ?? 0, session.lastNotificationAt ?? 0) >
        (session.lastViewedAt ?? 0),
  };
}
