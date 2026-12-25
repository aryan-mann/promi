import type { DatabaseSync } from "node:sqlite";
import type {
  ChatInfo,
  ChatMetadata,
  ChatTagCatalogUpdate,
  ChatTagDefinition,
  Project,
  ProjectThread,
  SessionMetadata,
} from "@promi/protocol";
import { PluginDiagnosticJournal } from "../../system/plugins/operation-diagnostics.js";
import { installProductRoleEpochs } from "../../system/product-tools/role-epochs.js";
import * as chats from "./chats.js";
import { backfillMessageCounts, importLegacyChatIndex } from "./legacy-json.js";
import { readDatabase, StoreState, toProductMetadata } from "./metadata.js";
import * as operations from "./operations.js";
import * as projects from "./projects.js";
import {
  createMigrationBackup,
  ensureDatabaseSchema,
  installAuxiliaryTables,
  installSubthreads,
  openDatabase,
  readDataVersion,
} from "./schema.js";
import * as tags from "./tags.js";
import type { StoredSession, StoredSessionInput } from "./types.js";

export { createMigrationBackup, PROMI_DATABASE_VERSION } from "./schema.js";
export { sessionKindSchema } from "./stored-session.js";
export type { SessionKind, StoredSession } from "./types.js";

/**
 * Durable product metadata around Pi's JSONL sessions.
 *
 * Conversation content remains owned by Pi. Promi stores the stable protocol identity and
 * product-only metadata in the profile's general SQLite database.
 */
export class SessionStore {
  private readonly state: StoreState;
  readonly pluginDiagnostics: PluginDiagnosticJournal;

  private constructor(
    databaseFile: string,
    database: DatabaseSync,
    sessions: StoredSession[],
    tags: ChatTagDefinition[],
    dataVersion: number,
  ) {
    this.state = new StoreState(databaseFile, database, sessions, tags, dataVersion);
    this.pluginDiagnostics = new PluginDiagnosticJournal(database);
  }

  /**
   * Opens the profile database, upgrading an older schema in one transaction. With a backup
   * directory, an upgrade first writes a verified private copy of the old database there.
   */
  static load(
    databaseFile: string,
    legacyChatIndexFile?: string,
    options: { backupDirectory?: string; offlineMetadataOnly?: boolean } = {},
  ): SessionStore {
    const database = openDatabase(databaseFile);
    try {
      ensureDatabaseSchema(database, (version) => {
        if (options.backupDirectory) createMigrationBackup(database, databaseFile, options.backupDirectory, version);
      });
      installSubthreads(database);
      installProductRoleEpochs(database);
      importLegacyChatIndex(database, legacyChatIndexFile);
      installAuxiliaryTables(database);
      PluginDiagnosticJournal.install(database);
      // Offline migration works on a disposable SQLite snapshot and must never follow
      // historical sessionFile pointers while migrating product metadata.
      if (!options.offlineMetadataOnly) backfillMessageCounts(database);
      const dataVersion = readDataVersion(database);
      const snapshot = readDatabase(database, databaseFile);
      return new SessionStore(databaseFile, database, snapshot.sessions, snapshot.tags, dataVersion);
    } catch (error) {
      database.close();
      throw error;
    }
  }

  list(): StoredSession[] {
    this.state.refreshIfChanged();
    return [...this.state.sessionsById.values()].sort((a, b) => b.lastMessageAt - a.lastMessageAt);
  }

  metadata(): SessionMetadata[] {
    return this.list().map((session) => ({
      id: session.id,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      sessionName: session.title,
    }));
  }

  needsVisibilityBackfill(): boolean {
    return !this.state.database.prepare("SELECT 1 FROM app_metadata WHERE key = 'thread_visibility_v1'").get();
  }

  /** Commit the one-time defaults together. A choice made during inspection always wins. */
  finishVisibilityBackfill(ids: readonly string[]): void {
    this.state.write(database => {
      if (!this.needsVisibilityBackfill()) return;
      const insert = database.prepare(`INSERT INTO chat_visibility (chat_id, visibility, set_by)
        SELECT id, 'background', 'model' FROM chats WHERE id = ? AND kind = 'chat' AND temporary = 0
          AND archived = 0 AND pinned = 0 AND user_managed_title = 0 AND snoozed_till IS NULL
        ON CONFLICT(chat_id) DO NOTHING`);
      for (const id of ids) insert.run(id);
      database.exec("INSERT INTO app_metadata (key, value) VALUES ('thread_visibility_v1', 'done')");
    }, ids.length ? "all" : "none");
  }

  productMetadata(): ChatMetadata[] {
    return this.list()
      .filter((session) => !session.temporary)
      .map(toProductMetadata);
  }

  productMetadataFor(id: string): ChatMetadata | undefined {
    const session = this.get(id);
    return session ? toProductMetadata(session) : undefined;
  }

  get(id: string): StoredSession | undefined {
    this.state.refreshIfChanged();
    return this.state.sessionsById.get(id);
  }

  profile(): StoredSession | undefined {
    this.state.refreshIfChanged();
    for (const session of this.state.sessionsById.values()) {
      if (session.kind === "profile") return session;
    }
    return undefined;
  }

  /** PRODUCT ROLE epoch only. Reads actual SQL tombstones, including other connections.
   * Not a task/source/policy/workspace grant. Capture BEFORE waiting, never rebaseline. */
  productRoleEpoch(id: string): string {
    return chats.productRoleEpoch(this.state, this, id);
  }

  /** Host compare-and-update for the model transition explicitly owned by a
   * branch action. Returns only the epoch after THAT guarded SQL mutation, not
   * a fresh grant or an arbitrary post-await role rebaseline. */
  setModelRefAtRoleEpoch(id: string, expected: string, modelRef: string): string {
    return chats.setModelRefAtRoleEpoch(this.state, this, id, expected, modelRef);
  }

  upsert(input: StoredSessionInput): StoredSession {
    return chats.upsert(this.state, input);
  }

  patch(id: string, changes: Partial<Omit<StoredSession, "id">>): StoredSession | undefined {
    return chats.patch(this.state, id, changes);
  }

  /**
   * Archive or restore a chat together with the sub-threads and forks nested beneath it. Archiving
   * records itself on each descendant it archives; restoring brings back exactly those, so a child
   * the user archived on its own stays archived. Returns every chat whose archive state changed.
   */
  setArchived(id: string, archived: boolean): StoredSession[] {
    return chats.setArchived(this.state, this, id, archived);
  }

  /** Clear every chat's own `/display` choice; returns how many chats had one. */
  clearDisplayModes(): number {
    return chats.clearDisplayModes(this.state);
  }

  appendInfo(
    id: string,
    info: Omit<ChatInfo, "createdAt">,
    createdAt = Date.now(),
  ): StoredSession | undefined {
    return chats.appendInfo(this, id, info, createdAt);
  }

  reserveForkNumber(parentChatId: string): number {
    return chats.reserveForkNumber(this.state, parentChatId);
  }

  appendModelInfo(
    id: string,
    info: Omit<ChatInfo, "createdAt">,
    createdAt = Date.now(),
  ): StoredSession | undefined {
    return chats.appendModelInfo(this, id, info, createdAt);
  }

  remove(id: string): void {
    chats.remove(this.state, id);
  }

  projects(): Project[] {
    return projects.projects(this.state);
  }

  threads(): ProjectThread[] {
    return projects.threads(this.state);
  }

  projectForChat(chatId: string): { project: Project; role: "coordinator" | "thread"; thread?: ProjectThread } | undefined {
    return projects.projectForChat(this.state, chatId);
  }

  createProject(input: Project): Project {
    return projects.createProject(this.state, input);
  }

  moveProjectUp(id: string): Project | undefined {
    return projects.moveProjectUp(this.state, this, id);
  }

  renameProject(id: string, name: string): Project | undefined {
    return projects.renameProject(this.state, this, id, name);
  }

  /** UI organization only: do not change the coordinator, children, order or membership. */
  setProjectSnoozedTill(id: string, snoozedTill: number | null): Project | undefined {
    return projects.setProjectSnoozedTill(this.state, this, id, snoozedTill);
  }

  createThread(input: ProjectThread): ProjectThread {
    return projects.createThread(this.state, input);
  }

  /** Move a regular chat's association and cwd together; never copy or delete its transcript or files. */
  moveThread(chatId: string, target: { projectId: string; name: string; goal: string; directory: string } | null): StoredSession {
    return projects.moveThread(this.state, this, chatId, target);
  }

  setProjectArchived(id: string, archived: boolean): Project | undefined {
    return projects.setProjectArchived(this.state, this, id, archived);
  }

  tagCatalog(): ChatTagDefinition[] {
    return tags.tagCatalog(this.state);
  }

  /** Legacy migration only. The product neither publishes nor edits tag assignments. */
  replaceTagCatalog(input: ChatTagCatalogUpdate): ChatTagDefinition[] {
    return tags.replaceTagCatalog(this.state, this, input);
  }

  beginChatChange(id: string, chatId: string, rowIdentity: string, label: string, rebuildJobId?: string): void {
    operations.beginChatChange(this.state.database, id, chatId, rowIdentity, label, rebuildJobId);
  }

  finishChatChange(id: string, title: string, content: string): void {
    operations.finishChatChange(this.state.database, id, title, content);
  }

  chatChangeReceipts() {
    return operations.chatChangeReceipts(this.state.database);
  }

  forgetChatChange(id: string): void {
    operations.forgetChatChange(this.state.database, id);
  }

  close(): void {
    this.state.database.close();
  }

  /** Give a watcher its own cursor so a cache refresh cannot hide an external commit from it. */
  observeExternalChanges(): () => boolean {
    let previous = readDataVersion(this.state.database);
    return () => {
      const version = readDataVersion(this.state.database);
      if (version === previous) return false;
      previous = version;
      return true;
    };
  }
}
