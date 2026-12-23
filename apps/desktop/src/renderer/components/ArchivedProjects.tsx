import { setProjectArchived } from "@promi/client";
import type { CoreStateEnvelope } from "@promi/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArchiveRestore } from "lucide-react";

import { bootstrapStateOptions, invalidateCoreState, useCoreConnection } from "../app-state-query.js";
import { ArchivePagination, archivePage, type ArchivePaging } from "./ArchivePagination.js";
import { Button } from "./ui/button.js";

const selectArchivedProjects = (envelope: Extract<CoreStateEnvelope, { section: "bootstrap" }>) =>
  envelope.state.projects.filter((project) => project.archived);

export function ArchivedProjects({ paging }: { paging: ArchivePaging }) {
  const connection = useCoreConnection();
  const queryClient = useQueryClient();
  const { data: projects = [], isPending, error } = useQuery({
    ...bootstrapStateOptions(connection),
    select: selectArchivedProjects,
  });
  const restore = useMutation({
    mutationFn: async (id: string) => {
      if (!connection) throw new Error("Promi is not connected");
      return setProjectArchived(connection, id, false);
    },
    onSuccess: () => {
      if (connection) void invalidateCoreState(queryClient, connection, "bootstrap");
    },
  });
  if (isPending) return <p role="status">Loading archived projects…</p>;
  if (error) return <p role="alert">{error.message}</p>;
  if (projects.length === 0) return <div className="settings-row settings-row-stack"><div><strong>No archived projects</strong><p>Projects you archive will appear here.</p></div></div>;
  const page = archivePage(projects, project => project.name, paging);
  if (page.items.length === 0) return <p className="settings-card-empty">No matching archived projects</p>;
  return <section className="archived-projects" aria-label="Archived projects">
    <ul className="archived-list">{page.items.map((project) => (
      <li key={project.id}>
        <div><strong>{project.name}</strong></div>
        <div className="archived-actions"><Button type="button" variant="outline" size="xs"
          disabled={restore.isPending} onClick={() => restore.mutate(project.id)}><ArchiveRestore />Restore</Button></div>
      </li>
    ))}</ul>
    <ArchivePagination label="archived projects" page={page.page} pages={page.pages} onPageChange={paging.onPageChange} />
    {restore.error ? <p role="alert">{restore.error.message}</p> : null}
  </section>;
}
