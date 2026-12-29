import { projectSchema, projectThreadSchema, type Project, type ProjectThread } from "@promi/protocol";
import { replaceChatDirectories } from "./chats.js";
import type { SessionStore } from "./index.js";
import type { StoreState } from "./metadata.js";
import { storedSessionSchema } from "./stored-session.js";
import type { ProjectRow, ProjectThreadRow, StoredSession } from "./types.js";

export function projects(state: StoreState): Project[] {
  state.refreshIfChanged();
  return (state.database.prepare(`
      SELECT id, name, directory, coordinator_chat_id, created_at, updated_at, position, archived, snoozed_till
      FROM projects ORDER BY position IS NULL, position, name COLLATE NOCASE, id
    `).all() as unknown as ProjectRow[]).map(projectFromRow);
}

export function threads(state: StoreState): ProjectThread[] {
  state.refreshIfChanged();
  return (state.database.prepare(`
      SELECT project_id, chat_id, name, goal, created_at
      FROM project_threads ORDER BY created_at, project_id, name
    `).all() as unknown as ProjectThreadRow[]).map(projectThreadFromRow);
}

export function projectForChat(
  state: StoreState,
  chatId: string,
): { project: Project; role: "coordinator" | "thread"; thread?: ProjectThread } | undefined {
  state.refreshIfChanged();
  const coordinator = state.database.prepare(`
      SELECT id, name, directory, coordinator_chat_id, created_at, updated_at, position, archived, snoozed_till
      FROM projects WHERE coordinator_chat_id = ?
    `).get(chatId) as ProjectRow | undefined;
  if (coordinator) return { project: projectFromRow(coordinator), role: "coordinator" };
  const row = state.database.prepare(`
      SELECT p.id, p.name AS project_name, p.directory, p.coordinator_chat_id, p.archived, p.snoozed_till,
        p.created_at AS project_created_at, p.updated_at, p.position, t.project_id, t.chat_id,
        t.name AS thread_name, t.goal, t.created_at AS thread_created_at
      FROM project_threads t JOIN projects p ON p.id = t.project_id WHERE t.chat_id = ?
    `).get(chatId) as (ProjectRow & {
    project_name: string; project_created_at: number;
    thread_name: string; thread_created_at: number; project_id: string;
    chat_id: string; goal: string;
  }) | undefined;
  if (!row) return undefined;
  return {
    project: projectFromRow({ ...row, name: row.project_name, created_at: row.project_created_at }),
    role: "thread",
    thread: projectThreadFromRow({ ...row, name: row.thread_name, created_at: row.thread_created_at }),
  };
}

export function createProject(state: StoreState, input: Project): Project {
  const project = projectSchema.parse(input);
  if (project.coordinatorChatId.startsWith("v:")) throw new Error("A virtual chat cannot coordinate a project");
  state.write((database) => {
    database.prepare(`INSERT INTO projects
        (id, name, directory, coordinator_chat_id, created_at, updated_at, position, archived, snoozed_till)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(project.id, project.name, project.directory, project.coordinatorChatId,
        project.createdAt, project.updatedAt, project.position ?? null, project.archived ? 1 : 0, project.snoozedTill ?? null);
  });
  return project;
}

export function moveProjectUp(
  state: StoreState,
  store: Pick<SessionStore, "projects">,
  id: string,
): Project | undefined {
  const ordered = store.projects();
  const currentIndex = ordered.findIndex((project) => project.id === id);
  if (currentIndex < 0) return undefined;
  const current = ordered[currentIndex];
  if (!current) return undefined;
  if (current.archived) return current;
  let previousIndex = currentIndex - 1;
  while (previousIndex >= 0 && ordered[previousIndex]?.archived) previousIndex -= 1;
  if (previousIndex < 0) return current;
  const previous = ordered[previousIndex];
  if (!previous) return undefined;
  ordered[currentIndex] = previous;
  ordered[previousIndex] = current;
  state.write((database) => {
    const update = database.prepare("UPDATE projects SET position = ? WHERE id = ?");
    ordered.forEach((project, position) => update.run(position, project.id));
    database.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(Date.now(), id);
  });
  return store.projects().find((project) => project.id === id);
}

export function renameProject(
  state: StoreState,
  store: Pick<SessionStore, "projects">,
  id: string,
  name: string,
): Project | undefined {
  const validated = projectSchema.shape.name.parse(name);
  const project = store.projects().find((candidate) => candidate.id === id);
  if (!project) return undefined;
  state.write((database) => {
    database.prepare("UPDATE projects SET name = ?, updated_at = ? WHERE id = ?")
      .run(validated, Date.now(), id);
  });
  return store.projects().find((candidate) => candidate.id === id);
}

export function setProjectSnoozedTill(
  state: StoreState,
  store: Pick<SessionStore, "projects">,
  id: string,
  snoozedTill: number | null,
): Project | undefined {
  const validated = projectSchema.shape.snoozedTill.unwrap().nullable().parse(snoozedTill);
  state.write((database) => {
    database.prepare("UPDATE projects SET snoozed_till = ?, updated_at = ? WHERE id = ?")
      .run(validated, Date.now(), id);
  });
  return store.projects().find((project) => project.id === id);
}

export function createThread(state: StoreState, input: ProjectThread): ProjectThread {
  const thread = projectThreadSchema.parse(input);
  if (thread.chatId.startsWith("v:")) throw new Error("A virtual chat cannot join a project");
  state.write((database) => {
    database.prepare(`INSERT INTO project_threads
        (project_id, chat_id, name, goal, created_at) VALUES (?, ?, ?, ?, ?)`)
      .run(thread.projectId, thread.chatId, thread.name, thread.goal, thread.createdAt);
  });
  return thread;
}

export function moveThread(
  state: StoreState,
  store: Pick<SessionStore, "get" | "projects">,
  chatId: string,
  target: { projectId: string; name: string; goal: string; directory: string } | null,
): StoredSession {
  const current = store.get(chatId);
  if (!current || current.surface || current.kind !== "chat" || current.temporary) throw new Error("Only regular chats can move into projects");
  if (store.projects().some((project) => project.coordinatorChatId === chatId)) {
    throw new Error("A project coordinator cannot move to another project");
  }
  state.write((database) => {
    const previous = database.prepare(`SELECT t.previous_cwd, t.added_grant, c.cwd
        FROM project_threads t JOIN chats c ON c.id = t.chat_id WHERE t.chat_id = ?`)
      .get(chatId) as { previous_cwd: string | null; added_grant: number; cwd: string | null } | undefined;
    const priorCwd = previous ? previous.previous_cwd : current.cwd ?? null;
    const nextCwd = target?.directory ?? priorCwd;
    const grants = current.trustedDirectories.filter((grant) =>
      !(previous?.added_grant === 1 && grant.path === previous.cwd));
    const existingGrant = target && grants.find((grant) => grant.path === target.directory);
    if (existingGrant?.access === "read") throw new Error("Project folder has a read-only chat grant");
    const addedGrant = target && !existingGrant ? 1 : 0;
    if (target && !existingGrant) grants.push({ path: target.directory, access: "read-write" });
    if (target) {
      const project = database.prepare("SELECT id FROM projects WHERE id = ? AND archived = 0")
        .get(target.projectId);
      if (!project) throw new Error("Active project not found");
    }
    database.prepare("DELETE FROM project_threads WHERE chat_id = ?").run(chatId);
    if (target) {
      database.prepare(`INSERT INTO project_threads
          (project_id, chat_id, name, goal, created_at, previous_cwd, added_grant)
          VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(target.projectId, chatId, target.name, target.goal, Date.now(), priorCwd, addedGrant);
      // A project thread belongs to its project, not under another chat.
      database.prepare("DELETE FROM chat_subthreads WHERE chat_id = ?").run(chatId);
    }
    database.prepare("UPDATE chats SET cwd = ?, updated_at = ? WHERE id = ?")
      .run(nextCwd, Date.now(), chatId);
    replaceChatDirectories(database, storedSessionSchema.parse({ ...current, cwd: nextCwd ?? undefined,
      trustedDirectories: grants }));
  });
  const updated = store.get(chatId);
  if (!updated) throw new Error("Moved chat could not be read");
  return updated;
}

export function setProjectArchived(
  state: StoreState,
  store: Pick<SessionStore, "projects">,
  id: string,
  archived: boolean,
): Project | undefined {
  if (!store.projects().some((project) => project.id === id)) return undefined;
  state.write((database) => {
    database.prepare("UPDATE projects SET archived = ?, updated_at = ? WHERE id = ? AND archived <> ?")
      .run(archived ? 1 : 0, Date.now(), id, archived ? 1 : 0);
  });
  return store.projects().find((project) => project.id === id);
}

function projectFromRow(row: ProjectRow): Project {
  return projectSchema.parse({ id: row.id, name: row.name, directory: row.directory,
    coordinatorChatId: row.coordinator_chat_id, createdAt: row.created_at, updatedAt: row.updated_at,
    ...(row.position === null ? {} : { position: row.position }),
    ...(row.snoozed_till === null ? {} : { snoozedTill: row.snoozed_till }), archived: row.archived === 1 });
}

function projectThreadFromRow(row: ProjectThreadRow): ProjectThread {
  return projectThreadSchema.parse({ projectId: row.project_id, chatId: row.chat_id,
    name: row.name, goal: row.goal, createdAt: row.created_at });
}
