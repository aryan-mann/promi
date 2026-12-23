import {
  chatTagCatalogUpdateSchema,
  type ChatTagCatalogUpdate,
  type ChatTagDefinition,
} from "@promi/protocol";
import type { SessionStore } from "./index.js";
import type { StoreState } from "./metadata.js";

export function tagCatalog(state: StoreState): ChatTagDefinition[] {
  state.refreshIfChanged();
  return state.tags.map((tag) => ({ ...tag }));
}

export function replaceTagCatalog(
  state: StoreState,
  store: Pick<SessionStore, "tagCatalog">,
  input: ChatTagCatalogUpdate,
): ChatTagDefinition[] {
  const next = chatTagCatalogUpdateSchema.parse(input).tags;
  state.refreshIfChanged();
  const assignments = [...state.sessionsById.values()].map(({ id, tags }) => ({ id, tags }));
  const knownIds = new Set(next.map((tag) => tag.id));
  state.write((database) => {
    database.exec("DELETE FROM chat_tags; DELETE FROM tags;");
    const insertTag = database.prepare(
      "INSERT INTO tags (id, position, name, description, color) VALUES (?, ?, ?, ?, ?)",
    );
    next.forEach((tag, position) =>
      insertTag.run(tag.id, position, tag.name, tag.description ?? "", tag.color));
    const insertAssignment = database.prepare(
      "INSERT INTO chat_tags (chat_id, tag_id, position) VALUES (?, ?, ?)",
    );
    for (const assignment of assignments) {
      assignment.tags.filter((id) => knownIds.has(id)).forEach((id, position) => {
        insertAssignment.run(assignment.id, id, position);
      });
    }
  });
  return store.tagCatalog();
}
