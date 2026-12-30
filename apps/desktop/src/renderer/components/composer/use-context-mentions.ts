import type { CanvasFileEntry, CoreConnection, CoreStateEnvelope } from "@promi/protocol";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { bootstrapStateOptions, chatStateOptions, settingsStateOptions } from "../../app-state-query.js";
import { fileListOptions } from "../../canvas/file-queries.js";
import { chatMentions, encodeDestination, quoteMentions, type ContextItem, type Mention, type ReplyExcerpt } from "./context-mentions.js";

const selectChats = ({ state }: Extract<CoreStateEnvelope, { section: "chats" }>) => state.chats;
const selectProjects = ({ state }: Extract<CoreStateEnvelope, { section: "bootstrap" }>) => ({
  projects: state.projects, threads: state.projectThreads,
});
const selectFilesystem = ({ state }: Extract<CoreStateEnvelope, { section: "settings" }>) => state.filesystem;

const shortcuts: ContextItem[] = [
  { kind: "scope", value: "file", label: "Files", prefix: '@"file:', description: "Browse folders" },
  { kind: "scope", value: "chat", label: "Chats", prefix: '@"chat:', description: "By project or title" },
  { kind: "scope", value: "quote", label: "Quote reply", prefix: '@"quote:', description: "Find a passage" },
];

function folder(path: string): CanvasFileEntry {
  return { kind: "directory", path, name: path.split(/[\\/]/u).filter(Boolean).at(-1) ?? path };
}

export function fileMentions(entries: CanvasFileEntry[], term: string): ContextItem[] {
  const search = term.toLowerCase();
  const unique = new Map(entries.map(entry => [entry.path, entry]));
  return [...unique.values()].filter(entry => entry.name.toLowerCase().includes(search) && !/[\r\n]/u.test(entry.path))
    .sort((a, b) => Number(b.name.toLowerCase().startsWith(search)) - Number(a.name.toLowerCase().startsWith(search)))
    .slice(0, 40).map(({ name, path, kind }) => {
      const row = { label: name, description: path.slice(0, -name.length) || path, value: `file:${path}` };
      if (kind === "directory") return { ...row, kind: "folder", prefix: `@"file:${path.replace(/[\\/]$/u, "")}/` };
      return { ...row, kind: "file", uri: path.split("/").map(encodeDestination).join("/") };
    });
}

/** Ask only for names in the active workspace/project or a folder the person navigates to.
 * Never crawl a global grant, load file bodies, or give another provider the draft. */
export function useContextMentions(connection: CoreConnection | undefined, sessionId: string | undefined,
  mention: Mention | undefined, reply: ReplyExcerpt | undefined) {
  const active = mention && sessionId && mention.scope !== "quote" ? connection : undefined;
  const chats = useQuery({ ...chatStateOptions(active), select: selectChats, placeholderData: undefined });
  const projects = useQuery({ ...bootstrapStateOptions(active), select: selectProjects, placeholderData: undefined });
  const fs = useQuery({ ...settingsStateOptions(mention?.scope === "chat" ? undefined : active), select: selectFilesystem, placeholderData: undefined });
  const { scope, term = "" } = mention ?? {};
  const open = Boolean(mention);
  const chatItems = useMemo(() => open && sessionId && (!scope || scope === "chat") && chats.data && projects.data
    ? chatMentions(term, sessionId, chats.data, projects.data.projects, projects.data.threads) : [],
  [open, scope, term, sessionId, chats.data, projects.data]);
  const thread = projects.data?.threads.find(t => t.chatId === sessionId);
  const project = projects.data?.projects.find(p => p.id === thread?.projectId || p.coordinatorChatId === sessionId);
  const grants = chats.data?.find(chat => chat.id === sessionId)?.trustedDirectories ?? [];
  const base = [...new Set([project?.directory, fs.data?.workspaceDirectory, ...grants.map(g => g.path)]
    .filter((path): path is string => Boolean(path)))];
  const slash = term.lastIndexOf("/");
  const directory = term.slice(0, slash + 1);
  const searchFiles = active && (scope === "file" || (!scope && term.length > 0));
  const paths = !searchFiles ? [] : directory.startsWith("/") ? [directory]
    : base.slice(0, 3).map(path => directory ? `${path}/${directory}` : path);
  const lists = useQueries({ queries: paths.map(path => ({
    ...fileListOptions(active, sessionId ?? "", path), retry: false, staleTime: 0,
  })) });
  if (!mention) return { items: [], status: undefined };
  const entries = lists.flatMap(list => list.isError || list.isFetching ? [] : list.data?.entries ?? []);
  if (searchFiles && !directory) {
    const roots = [...base, ...(fs.data?.trustedDirectories.map(grant => grant.path) ?? [])];
    entries.unshift(...roots.map(folder));
  }
  const files = fileMentions(entries, term.slice(slash + 1));
  const quotes = reply && (!scope || scope === "quote") ? quoteMentions(term, reply) : [];
  let items: ContextItem[];
  if (scope) items = scope === "file" ? files : scope === "chat" ? chatItems : quotes;
  else if (!term) items = [...shortcuts.slice(0, reply ? 3 : 2), ...chatItems.slice(0, 5)];
  else items = [...chatItems.slice(0, 6), ...files.slice(0, 8), ...quotes.slice(0, 4)];
  const status = lists.some(list => list.isFetching) ? "Looking for files…"
    : (scope === "file" || directory) && lists.length && lists.every(list => list.isError) ? "Couldn’t list a folder. Check the path and chat access."
    : lists.some(list => list.data?.truncated) ? "Showing the first 500 entries per folder."
    : undefined;
  return { items, status };
}
