import type { ChatMetadata, Project, ProjectThread } from "@promi/protocol";
import { blockText, replyTarget } from "../../picking/reply-target.js";
import { MAX_EXCERPT, type Excerpt } from "../../picking/picks.js";
import { composerMentionStart } from "./suggestion-queries.js";

type Scope = "file" | "chat" | "quote";
export type Mention = { start: number; term: string; scope?: Scope };
export type ContextItem = { value: string; label: string; description: string } & (
  | { kind: "chat"; uri: string }
  | { kind: "coordinator"; uri: string }
  | { kind: "file"; uri: string }
  | { kind: "folder"; prefix: string }
  | { kind: "scope"; prefix: string }
  | { kind: "quote"; source: string; excerpt: Excerpt; extend?: string }
);

export function contextMention(text: string, cursor: number): Mention | undefined {
  const start = composerMentionStart(text, cursor, ["@"]);
  if (start === undefined) return;
  const term = text.slice(start + 1, cursor).replace(/^"/u, "");
  for (const scope of ["file", "chat", "quote"] as const) {
    if (term.startsWith(`${scope}:`)) return { start, scope, term: term.slice(scope.length + 1) };
  }
  return { start, term };
}

export function chatMentions(term: string, sessionId: string,
  chats: readonly Pick<ChatMetadata, "id" | "title" | "kind" | "archived" | "lastMessageAt" | "visibility" | "surface">[],
  projects: readonly Pick<Project, "id" | "name" | "archived" | "coordinatorChatId">[],
  threads: readonly Pick<ProjectThread, "projectId" | "chatId">[],
): ContextItem[] {
  const owners = new Map(projects.map(p => [p.id, p]));
  const coordinators = new Map(projects.map(p => [p.coordinatorChatId, p]));
  const members = new Map(threads.map(t => [t.chatId, owners.get(t.projectId)]));
  const current = coordinators.get(sessionId) ?? members.get(sessionId);
  const query = term.toLowerCase();
  const hits: { score: number; chat: typeof chats[number]; label: string; description: string; coordinator: boolean }[] = [];
  for (const chat of chats) {
    const coordinator = coordinators.get(chat.id);
    const project = coordinator ?? members.get(chat.id);
    if (chat.id === sessionId || chat.archived || project?.archived) continue;
    const label = coordinator?.name ?? (chat.kind === "profile" ? "Promi" : chat.title);
    const role = coordinator ? "Coordinator" : chat.kind === "profile" ? "Main chat" : chat.surface ? "Linked chat" : "Chat";
    const description = !coordinator && project ? `${role} · ${project.name}` : role;
    const name = label.toLowerCase();
    if (!`${name} ${description} ${chat.title}`.toLowerCase().includes(query)) continue;
    const score = (query && name === query ? 16 : query && name.startsWith(query) ? 8 : 0)
      + (current && current === project ? 4 : 0) + (coordinator ? 2 : 0) - (chat.visibility === "background" ? 1 : 0);
    hits.push({ score, chat, label, description, coordinator: Boolean(coordinator) });
  }
  hits.sort((a, b) => b.score - a.score || b.chat.lastMessageAt - a.chat.lastMessageAt);
  return hits.slice(0, 30).map(({ chat, label, description, coordinator }) => ({
    kind: coordinator ? "coordinator" : "chat", value: `chat:${chat.id}`, label,
    description: hits.some(hit => hit.chat !== chat && hit.label === label && hit.description === description)
      ? `${description} · ${chat.id.slice(0, 8)}` : description,
    uri: `?chat=${encodeDestination(chat.id)}`,
  }));
}

// Encode Markdown delimiters too, including parentheses left intact by encodeURIComponent.
export function encodeDestination(part: string) {
  return encodeURIComponent(part).replace(/[()'*]/gu, c => `%${c.charCodeAt(0).toString(16)}`);
}

export type ReplyExcerpt = { source: string; blocks: Excerpt[] };

/** Snapshot the rendered words once when @ opens. No transcript, tool or other chat lookup. */
export function latestReply(sessionId: string): ReplyExcerpt | undefined {
  const view = Array.from(document.querySelectorAll<HTMLElement>("[data-pick-session]"))
    .find(node => node.dataset.pickSession === sessionId);
  const reply = Array.from(view?.querySelectorAll<HTMLElement>("[data-pick-message]") ?? []).at(-1);
  if (!reply?.dataset.pickMessage) return;
  const counts = new Map<string, number>();
  const blocks: Excerpt[] = [];
  const selector = "p,h1,h2,h3,h4,h5,h6,li,pre,td,th";
  for (const node of reply.querySelectorAll<HTMLElement>(selector)) {
    const tag = node.localName;
    const index = (counts.get(tag) ?? 0) + 1;
    counts.set(tag, index);
    if (node.parentElement?.closest(selector) || replyTarget(node, sessionId) !== node) continue;
    const text = blockText(node);
    if (text) blocks.push({ location: `${tag} ${index}`, text });
  }
  if (blocks.length) return { source: `Assistant reply ${reply.dataset.pickMessage}`, blocks };
}

/** Enter picks a matching block. Tab after a phrase starts a range, e.g. @start…end. */
export function quoteMentions(term: string, reply: ReplyExcerpt): ContextItem[] {
  const items: ContextItem[] = [];
  const [head = "", tail] = term.split(/…|\.\.\./u, 2);
  if (tail !== undefined && !head) return [];
  for (const [i, block] of reply.blocks.entries()) {
    const start = block.text.toLowerCase().indexOf(head.toLowerCase());
    if (start < 0) continue;
    let text = block.text;
    let location = block.location;
    if (tail !== undefined) {
      text = text.slice(start);
      const pattern = tail.toLowerCase();
      let end = text.toLowerCase().indexOf(pattern, head.length);
      for (let j = i + 1; end < 0 && j < reply.blocks.length && text.length < MAX_EXCERPT; j++) {
        const next = reply.blocks[j];
        if (!next) break;
        text += `\n${next.text}`;
        location = `${block.location} – ${next.location}`;
        end = text.toLowerCase().indexOf(pattern, head.length);
      }
      if (end < 0) continue;
      if (tail) {
        const wordEnd = text.slice(end + tail.length).search(/[\s.,;:!?)]/u);
        if (wordEnd >= 0) text = text.slice(0, end + tail.length + wordEnd);
      }
      location += " · selection";
    }
    if (text.length > MAX_EXCERPT) {
      if (tail !== undefined) continue;
      const offset = Math.max(0, start - 100);
      text = text.slice(offset, offset + MAX_EXCERPT);
      location += " · selection";
    }
    const extend = head && tail === undefined ? `@"quote:${head}…` : undefined;
    const snippet = Math.max(0, text.toLowerCase().indexOf(head.toLowerCase()) - 18);
    const label = tail && text.length > 80 ? `${text.slice(0, 32)}…${text.slice(-40)}`
      : text.slice(snippet, snippet + 100);
    items.push({ kind: "quote", label, description: extend ? "Quote · Tab to extend" : tail === "" ? "Type the ending" : "Quote reply",
      source: reply.source, value: `quote:${i}`, excerpt: { text, location }, extend });
    if (items.length === 10) break;
  }
  return items;
}
