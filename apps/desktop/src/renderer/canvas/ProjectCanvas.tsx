import { AppRoute } from "../../../scripts/app-routes.mjs";
import { readProjectFile, renameProject, updateProjectInstructions } from "@promi/client";
import { useNavigate } from "@tanstack/react-router";
import type { CoreConnection, Project, ProjectThread, ChatMetadata, UserInfoFile } from "@promi/protocol";
import { queryOptions, skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useId, useState, type FormEvent } from "react";

import { isBackground, selectWaitingChatIds } from "../chat-organization.js";
import { BACKGROUND_SECTION } from "../project-navigation.js";
import { activityStateOptions, bootstrapStateOptions, chatStateOptions, invalidateCoreState, useCoreConnection } from "../app-state-query.js";
import { ChatImageSession } from "../components/ChatImage.js";
import { ChatEmoji } from "../components/ChatEmoji.js";
import { chatMeta } from "../components/ChatList.js";
import { ChatMarkdownSource } from "../components/ChatMarkdownSource.js";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../components/ui/dialog.js";
import { Button } from "../components/ui/button.js";
import { Input } from "../components/ui/input.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/ui/tabs.js";
import { useCanvas } from "./actions.js";
import type { CanvasConfig } from "./types.js";

function projectFileOptions(connection: CoreConnection | undefined, id: string, file: "plan" | "instructions") {
  return queryOptions({
    queryKey: ["project-file", connection?.serverId ?? "pending", id, file] as const,
    queryFn: connection ? () => readProjectFile(connection, id, file) : skipToken,
  });
}

export function ProjectPlan({ content, sessionId }: { content: string; sessionId: string }) {
  return <div className="project-plan markdown" data-semantic-id="project-plan">
    <ChatImageSession sessionId={sessionId}>
      <ChatMarkdownSource>{content}</ChatMarkdownSource>
    </ChatImageSession>
  </div>;
}

export function ProjectHeading({ name, onRename }: { name: string; onRename: () => void }) {
  return <header className="project-home-heading">
    <h1><Button unstyled type="button" aria-label={`Rename project ${name}`} onClick={onRename}>{name}</Button></h1>
  </header>;
}

export function ProjectCanvas({ config }: { config: CanvasConfig<"project"> }) {
  const connection = useCoreConnection();
  const bootstrap = useQuery(bootstrapStateOptions(connection));
  const chatState = useQuery(chatStateOptions(connection));
  const project = bootstrap.data?.state.projects.find((item) => item.id === config.projectId);
  if (bootstrap.isPending) return <p className="project-canvas-message">Loading project…</p>;
  if (!project) return <p className="project-canvas-message" role="alert">This project is no longer available.</p>;
  return <ProjectOverview project={project}
    threads={bootstrap.data?.state.projectThreads.filter((thread) => thread.projectId === project.id) ?? []}
    chats={chatState.data?.state.chats ?? []}
  />;
}

function ProjectOverview({ project, threads, chats }: {
  project: Project;
  threads: readonly ProjectThread[];
  chats: readonly ChatMetadata[];
}) {
  const [renameOpen, setRenameOpen] = useState(false);
  const connection = useCoreConnection();
  const { data: waiting } = useQuery({ ...activityStateOptions(connection), select: selectWaitingChatIds });
  const quiet = new Set(chats.filter(chat => isBackground(chat) && !waiting?.includes(chat.id)).map(chat => chat.id));
  const visible = threads.filter(thread => !quiet.has(thread.chatId));
  const background = threads.filter(thread => quiet.has(thread.chatId));
  return (
    <div className="project-overview" data-semantic-id="project-overview" aria-label={`${project.name} overview`}>
      <ProjectHeading name={project.name} onRename={() => setRenameOpen(true)} />
      <Tabs defaultValue="info" className="project-tabs">
        <TabsList variant="line" className="project-tab-list">
          <TabsTrigger value="info">Info</TabsTrigger>
          <TabsTrigger value="setup">Setup</TabsTrigger>
          <TabsTrigger value="threads">Threads{visible.length > 0 ? <span className="project-tab-count">{visible.length}</span> : null}</TabsTrigger>
        </TabsList>
        <TabsContent value="info" className="project-tab-panel"><PlanPanel project={project} /></TabsContent>
        <TabsContent value="setup" className="project-tab-panel"><InstructionsPanel key={project.id} project={project} /></TabsContent>
        <TabsContent value="threads" className="project-tab-panel">
          {threads.length === 0 ? <p>No threads yet. Ask the project chat to start one.</p> : null}
          {visible.length > 0 ? <ThreadsPanel threads={visible} chats={chats} /> : null}
          {background.length > 0 ? <details>
            <summary className="cursor-pointer py-2 text-sm">{BACKGROUND_SECTION} ({background.length})</summary>
            <ThreadsPanel threads={background} chats={chats} />
          </details> : null}
        </TabsContent>
      </Tabs>
      {renameOpen ? <RenameProjectDialog project={project} onClose={() => setRenameOpen(false)} /> : null}
    </div>
  );
}

function RefreshButton({ label, onClick }: { label: string; onClick: () => void }) {
  return <Button type="button" variant="ghost" size="icon-sm" aria-label={label} title={label} onClick={onClick}>
    <RefreshCw aria-hidden="true" />
  </Button>;
}

function PlanPanel({ project }: { project: Project }) {
  const connection = useCoreConnection();
  const { sessionId } = useCanvas();
  const plan = useQuery(projectFileOptions(connection, project.id, "plan"));
  return <>
    {plan.isPending ? <p>Loading plan…</p>
      : plan.error ? <p role="alert">{plan.error.message}</p>
      : plan.data?.content ? <ProjectPlan content={plan.data.content} sessionId={sessionId} />
      : <p>The project plan is empty.</p>}
    <div className="project-home-actions"><RefreshButton label="Refresh plan" onClick={() => void plan.refetch()} /></div>
  </>;
}

function InstructionsPanel({ project }: { project: Project }) {
  const connection = useCoreConnection();
  const queryClient = useQueryClient();
  const options = projectFileOptions(connection, project.id, "instructions");
  const file = useQuery(options);
  const refresh = () => void file.refetch();
  if (file.data) {
    return <InstructionsEditor project={project} initial={file.data} onRefresh={refresh}
      onSaved={(next) => queryClient.setQueryData(options.queryKey, next)} />;
  }
  if (file.isPending) return <p>Loading instructions…</p>;
  return <>
    <p role="alert">{file.error?.message ?? "Could not load instructions."}</p>
    <div className="project-home-actions"><Button type="button" variant="outline" size="sm" onClick={refresh}>Retry</Button></div>
  </>;
}

function InstructionsEditor({ project, initial, onSaved, onRefresh }: {
  project: Project;
  initial: UserInfoFile;
  onSaved: (next: UserInfoFile) => void;
  onRefresh: () => void;
}) {
  const connection = useCoreConnection();
  const fieldId = useId();
  const [draft, setDraft] = useState(initial.content);
  const [baseRevision, setBaseRevision] = useState(initial.revision);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const changedElsewhere = initial.revision !== baseRevision;
  const canSave = Boolean(connection) && !saving && !changedElsewhere && draft !== initial.content;
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!connection || !canSave) return;
    setSaving(true);
    setError(undefined);
    try {
      const result = await updateProjectInstructions(connection, project.id, { content: draft, revision: initial.revision });
      setBaseRevision(result.revision);
      onSaved(result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      onRefresh();
    } finally {
      setSaving(false);
    }
  };
  const loadLatest = () => {
    setDraft(initial.content);
    setBaseRevision(initial.revision);
    setError(undefined);
  };
  return <form className="project-instructions-form" onSubmit={(event) => void save(event)}>
    <label className="project-field-label" htmlFor={fieldId}>Instructions</label>
    <textarea id={fieldId} value={draft} onChange={(event) => setDraft(event.target.value)}
      placeholder="Goals, constraints, and conventions for this project" maxLength={60_000} rows={10} />
    {changedElsewhere ? <p role="alert">These instructions changed elsewhere. Load the latest version before saving.</p> : null}
    {error ? <p role="alert">{error}</p> : null}
    <div className="project-home-actions">
      {changedElsewhere ? <Button type="button" variant="outline" size="sm" onClick={loadLatest}>Load latest</Button> : null}
      <Button type="submit" size="sm" disabled={!canSave}>{saving ? "Saving…" : "Save"}</Button>
      <RefreshButton label="Refresh instructions" onClick={onRefresh} />
    </div>
  </form>;
}

function ThreadsPanel({ threads, chats }: { threads: readonly ProjectThread[]; chats: readonly ChatMetadata[] }) {
  const navigate = useNavigate();
  return <ul className="project-home-threads">{threads.map((thread) => {
    const chat = chats.find((entry) => entry.id === thread.chatId);
    return <li key={thread.chatId}>
      <Button type="button" variant="ghost" data-semantic-id="project-thread-link"
        onClick={() => void navigate({ to: AppRoute.Chat, search: { chat: thread.chatId } })}>
        <strong><ChatEmoji chat={chat} />{chat?.title ?? thread.name}</strong>
        {chat ? <span>{chatMeta(chat.lastMessageAt)}</span> : null}
      </Button>
    </li>;
  })}</ul>;
}

function RenameProjectDialog({ project, onClose }: { project: Project; onClose: () => void }) {
  const connection = useCoreConnection();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(project.name);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const name = draft.trim();
  const rename = async (event: FormEvent) => {
    event.preventDefault();
    if (!connection || saving || !name) return;
    setSaving(true);
    setError(undefined);
    try {
      await renameProject(connection, project.id, name);
      await invalidateCoreState(queryClient, connection, "bootstrap");
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  };
  return <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
    <DialogContent>
      <DialogTitle>Rename project</DialogTitle>
      <DialogDescription>The project folder stays at its original path.</DialogDescription>
      <form className="project-rename-form" onSubmit={(event) => void rename(event)}>
        <Input aria-label="Project name" value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={120} required autoFocus />
        {error ? <p role="alert">{error}</p> : null}
        <Button type="submit" disabled={saving || !name}>{saving ? "Saving…" : "Save"}</Button>
      </form>
    </DialogContent>
  </Dialog>;
}
