import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { chatTagDefinitionSchema, chatTagNameSchema, type ChatTagDefinition } from "@promi/protocol";
import { freezeLegacySync } from "@promi/runtime/history";
import { z } from "zod";
import {
  reportSkippedSession,
  storedSessionBaseSchema,
  storedSessionSchema,
  transcriptModifiedAt,
} from "./stored-session.js";
import type { StoredSession, StoreSnapshot } from "./types.js";

const LEGACY_IMPORT_KEY = "legacy_chats_json_imported";
const MESSAGE_COUNT_BACKFILL_KEY = "message_counts_backfilled";

const legacyStoredSessionSchema = storedSessionBaseSchema
  .extend({ tags: z.array(chatTagNameSchema).max(20).default([]) })
  .transform((session) => ({
    ...session,
    lastMessageAt:
      session.lastMessageAt ?? transcriptModifiedAt(session.sessionFile) ?? session.updatedAt,
  }));

type LegacyStoredSession = z.infer<typeof legacyStoredSessionSchema>;

const storeSchema = z.object({
  version: z.literal(4),
  tags: z.array(z.unknown()),
  sessions: z.array(z.unknown()),
});
const versionThreeStoreSchema = z.object({
  version: z.literal(3),
  sessions: z.array(z.unknown()),
});
const versionTwoStoreSchema = z.object({
  version: z.literal(2),
  sessions: z.array(z.unknown()),
});
const legacyChatSchema = z.object({
  id: z.string(),
  sessionFile: z.string(),
  title: z.string(),
  mode: z.enum(["chat", "onboarding"]).optional(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  modelRef: z.string().optional(),
  cwd: z.string().optional(),
});
const legacyStoreSchema = z.object({
  version: z.number(),
  chats: z.array(z.unknown()),
});

export function importLegacyChatIndex(database: DatabaseSync, legacyChatIndexFile?: string): void {
  if (!hasMetadata(database, LEGACY_IMPORT_KEY)) {
    const imported = legacyChatIndexFile && existsSync(legacyChatIndexFile)
      ? readLegacyChatIndex(legacyChatIndexFile)
      : { sessions: [], tags: [] };
    replaceDatabaseContents(database, imported, true);
  }
}

function replaceDatabaseContents(
  database: DatabaseSync,
  snapshot: StoreSnapshot,
  markLegacyImported: boolean,
): void {
  database.exec("BEGIN IMMEDIATE");
  try {
    database.exec(`
      DELETE FROM chat_infos;
      DELETE FROM chat_tags;
      DELETE FROM chat_trusted_directories;
      DELETE FROM chat_resources;
      DELETE FROM chats;
      DELETE FROM tags;
    `);

    const insertTag = database.prepare(
      "INSERT INTO tags (id, position, name, description, color) VALUES (?, ?, ?, ?, ?)",
    );
    snapshot.tags.forEach((tag, position) => {
      insertTag.run(tag.id, position, tag.name, tag.description ?? "", tag.color);
    });

    const insertChat = database.prepare(`
      INSERT INTO chats (
        id, session_file, cwd, title, user_managed_title, kind, created_at, updated_at,
        last_message_at, message_count, last_completed_at, last_notification_at, last_viewed_at,
        import_source, model_ref, archived, pinned, snoozed_till, temporary
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertInfo = database.prepare(`
      INSERT INTO chat_infos (chat_id, position, title, description, created_at)
      VALUES (?, ?, ?, ?, ?)
    `);
    const insertChatTag = database.prepare(
      "INSERT INTO chat_tags (chat_id, tag_id, position) VALUES (?, ?, ?)",
    );
    const insertTrustedDirectory = database.prepare(`
      INSERT INTO chat_trusted_directories (chat_id, position, path, access)
      VALUES (?, ?, ?, ?)
    `);

    for (const chat of snapshot.sessions) {
      insertChat.run(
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
      );
      chat.infos.forEach((info, position) => {
        insertInfo.run(chat.id, position, info.title, info.description, info.createdAt);
      });
      chat.tags.forEach((tagId, position) => {
        insertChatTag.run(chat.id, tagId, position);
      });
      chat.trustedDirectories.forEach((directory, position) => {
        insertTrustedDirectory.run(chat.id, position, directory.path, directory.access);
      });
    }

    if (markLegacyImported) {
      database.prepare(`
        INSERT INTO app_metadata (key, value) VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
      `).run(LEGACY_IMPORT_KEY, new Date().toISOString());
    }
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

function readLegacyChatIndex(file: string): StoreSnapshot {
  let input: unknown;
  try {
    input = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`Could not read legacy chat metadata from ${file}`, { cause: error });
  }

  const current = storeSchema.safeParse(input);
  if (current.success) {
    const tags = validTagDefinitions(current.data.tags, file);
    const knownTagIds = new Set(tags.map((tag) => tag.id));
    const sessions = validSessions(current.data.sessions, file).map((session) => ({
      ...session,
      tags: session.tags.filter((id) => knownTagIds.has(id)),
    }));
    return { sessions, tags };
  }

  const versionThree = versionThreeStoreSchema.safeParse(input);
  if (versionThree.success) {
    return migrateLegacySessions(validLegacySessions(versionThree.data.sessions, file));
  }
  const versionTwo = versionTwoStoreSchema.safeParse(input);
  if (versionTwo.success) {
    return migrateLegacySessions(validLegacySessions(versionTwo.data.sessions, file));
  }

  const legacy = legacyStoreSchema.safeParse(input);
  if (legacy.success) {
    const sessions = legacy.data.chats
      .flatMap((value, index) => {
        const parsed = legacyChatSchema.safeParse(value);
        if (parsed.success) return [parsed.data];
        reportSkippedSession(file, index);
        return [];
      })
      .map((chat) => legacyStoredSessionSchema.parse({
        id: chat.id,
        sessionFile: chat.sessionFile,
        title: chat.title,
        infos: [],
        kind: chat.mode === "onboarding" ? "profile" : "chat",
        createdAt: chat.createdAt,
        updatedAt: chat.updatedAt,
        lastMessageAt: transcriptModifiedAt(chat.sessionFile) ?? chat.updatedAt,
        tags: [],
        archived: false,
        trustedDirectories: [],
        ...(chat.modelRef ? { modelRef: chat.modelRef } : {}),
        ...(chat.cwd === undefined ? {} : { cwd: chat.cwd }),
      }));
    return migrateLegacySessions(sessions);
  }

  throw new Error(`Unsupported legacy chat metadata format in ${file}`);
}

function migrateLegacySessions(legacySessions: readonly LegacyStoredSession[]): StoreSnapshot {
  const definitions = new Map<string, ChatTagDefinition>();
  const sessions = legacySessions.map((session) => {
    const ids = session.tags.map((name) => {
      const key = name.normalize("NFKC").trim().toLocaleLowerCase();
      let definition = definitions.get(key);
      if (!definition) {
        definition = { id: randomUUID(), name, color: defaultTagColor(key) };
        definitions.set(key, definition);
      }
      return definition.id;
    });
    return storedSessionSchema.parse({ ...session, tags: [...new Set(ids)] });
  });
  return { sessions, tags: [...definitions.values()] };
}

/** Recover every independently valid legacy row without requiring its transcript to exist yet. */
function validSessions(values: readonly unknown[], file: string): StoredSession[] {
  return values.flatMap((value, index) => {
    const parsed = storedSessionSchema.safeParse(value);
    if (parsed.success) return [parsed.data];
    reportSkippedSession(file, index);
    return [];
  });
}

function validLegacySessions(values: readonly unknown[], file: string): LegacyStoredSession[] {
  return values.flatMap((value, index) => {
    const parsed = legacyStoredSessionSchema.safeParse(value);
    if (parsed.success) return [parsed.data];
    reportSkippedSession(file, index);
    return [];
  });
}

function validTagDefinitions(values: readonly unknown[], file: string): ChatTagDefinition[] {
  const definitions: ChatTagDefinition[] = [];
  const ids = new Set<string>();
  const names = new Set<string>();
  values.forEach((value, index) => {
    const parsed = chatTagDefinitionSchema.safeParse(value);
    const name = parsed.success
      ? parsed.data.name.normalize("NFKC").trim().toLocaleLowerCase()
      : undefined;
    if (!parsed.success || ids.has(parsed.data.id) || names.has(name ?? "")) {
      process.stderr.write(`Skipped invalid tag definition ${index} in ${file}\n`);
      return;
    }
    definitions.push(parsed.data);
    ids.add(parsed.data.id);
    names.add(name ?? "");
  });
  return definitions;
}

const TAG_COLORS = [
  "#d97757",
  "#c084fc",
  "#60a5fa",
  "#2dd4bf",
  "#84cc16",
  "#f59e0b",
  "#f472b6",
] as const;

function defaultTagColor(value: string): string {
  let hash = 2_166_136_261;
  for (const character of value) {
    hash ^= character.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 16_777_619);
  }
  return TAG_COLORS[(hash >>> 0) % TAG_COLORS.length] ?? TAG_COLORS[0];
}

export function backfillMessageCounts(database: DatabaseSync): void {
  if (hasMetadata(database, MESSAGE_COUNT_BACKFILL_KEY)) return;
  const rows = database.prepare("SELECT id, session_file FROM chats").all() as unknown as Array<{
    id: string;
    session_file: string;
  }>;
  const update = database.prepare("UPDATE chats SET message_count = ? WHERE id = ?");
  database.exec("BEGIN IMMEDIATE");
  try {
    for (const row of rows) update.run(transcriptMessageCount(row.session_file), row.id);
    database.prepare("INSERT INTO app_metadata (key, value) VALUES (?, ?)")
      .run(MESSAGE_COUNT_BACKFILL_KEY, "1");
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

function hasMetadata(database: DatabaseSync, key: string): boolean {
  return database.prepare("SELECT 1 FROM app_metadata WHERE key = ?").get(key) !== undefined;
}

function transcriptMessageCount(sessionFile: string): number {
  if (!sessionFile) return 0;
  try {
    const source = freezeLegacySync(sessionFile);
    const byId = new Map(source.entries.map(entry => [entry.id, entry]));
    let leaf = source.selected, count = 0;
    while (leaf !== null) {
      const entry = byId.get(leaf);
      if (!entry) throw new Error("Legacy metadata branch is incomplete");
      if ((entry.type === "message" && (entry.message.role === "user" || entry.message.role === "assistant"))
        || (entry.type === "custom_message" && entry.customType === "promi.notification")) count++;
      leaf = entry.parentId;
    }
    return count;
  } catch {
    return 0;
  }
}
