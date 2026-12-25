import { useUserInfoQuery } from "../user-info-query.js";
import { fetchSessionTrajectory, submitSessionMessage } from "@promi/client";
import type { ChatMetadata, CoreStateEnvelope, SessionTrajectory } from "@promi/protocol";
import { useQuery } from "@tanstack/react-query";
import { ArrowUp, Check, CheckCheck, ChevronRight, CircleHelp, LoaderCircle, PanelLeft, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";

import { activityStateOptions, chatStateOptions, useCoreConnection } from "../app-state-query.js";
import { isBackground, selectWaitingChatIds } from "../chat-organization.js";
import { recentChatAvatar } from "./recent-chat-rail.js";
import { useMobileLayout } from "../use-mobile-layout.js";
import { Button } from "./ui/button.js";
import { AgentMark } from "./AgentMark.js";

/** needs: waiting on you · unread: finished, not opened · working · done: finished and already seen. */
type AgentState = "needs" | "unread" | "working" | "done";
interface Agent { chat: ChatMetadata; state: AgentState; operation?: { label: string; startedAt: number } }

const EASE = [0.32, 0.72, 0, 1] as const;
const SPRING = { type: "spring", stiffness: 640, damping: 40, mass: 0.7 } as const;
const STATES: readonly AgentState[] = ["needs", "unread", "working", "done"];
const SECTION_LABEL: Record<AgentState, string> = { needs: "Needs you", unread: "Unread", working: "Working", done: "Done recently" };
/** Finished chats you've already opened stay listed this long. */
const RECENT_DONE_MS = 2 * 60 * 60 * 1000;
const MAX_RECENT_DONE = 5;

/** The open island's sections, always in this order. */
type PanelSection = "needs" | "review" | "today";
interface PanelItem { chat: ChatMetadata; section: PanelSection; working: boolean; operation?: { label: string; startedAt: number } }
const PANEL_SECTIONS: readonly { id: PanelSection; label: string }[] = [
  { id: "needs", label: "Needs your approval" },
  { id: "review", label: "Needs review" },
  { id: "today", label: "Earlier" },
];
const TODAY_MS = 24 * 60 * 60 * 1000;
const MAX_TODAY = 10;
/** Which panel section a phone status pill opens. */
const SECTION_FOR_STATE: Record<AgentState, PanelSection> = { needs: "needs", unread: "review", working: "today", done: "today" };

function itemSubtitle(item: PanelItem, now: number): string {
  if (item.section === "needs") return "Waiting for your answer";
  if (item.working) return item.operation ? `${item.operation.label} · ${elapsed(now - item.operation.startedAt)}` : "Working…";
  if (item.section === "review") {
    const replies = item.chat.unreadCount ?? 0;
    return `${replies > 1 ? `${replies} new replies` : replies === 1 ? "New reply" : "Marked unread"} · ${ago(now - finishedAt(item.chat))}`;
  }
  return ago(now - item.chat.lastMessageAt);
}

const selectChats = (envelope: Extract<CoreStateEnvelope, { section: "chats" }>) => envelope.state;
const selectActivity = (envelope: Extract<CoreStateEnvelope, { section: "activity" }>) => ({
  waiting: selectWaitingChatIds(envelope),
  asks: envelope.state.interactions.map((interaction) => ({
    sessionId: interaction.sessionId,
    title: "title" in interaction ? interaction.title : undefined,
  })),
  operations: envelope.state.operations,
});

function ago(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return seconds < 5 ? "just now" : `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`;
}

function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

function plural(count: number, one: string, many: string) { return `${count} ${count === 1 ? one : many}`; }
const finishedAt = (chat: ChatMetadata) => chat.lastCompletedAt ?? chat.lastMessageAt;

type Tone = Exclude<AgentState, "done"> | "idle";

/** The one-line story, most urgent first. Already-seen work never takes the pill. */
function headline(counts: Record<AgentState, number>): { text: string; short: string; tone: Tone } {
  if (counts.needs) return { text: `${plural(counts.needs, "agent needs", "agents need")} you`, short: String(counts.needs), tone: "needs" };
  if (counts.unread) return { text: `${plural(counts.unread, "agent is", "agents are")} done`, short: String(counts.unread), tone: "unread" };
  if (counts.working) return { text: `${plural(counts.working, "agent", "agents")} working`, short: String(counts.working), tone: "working" };
  return { text: "Promi", short: "", tone: "idle" };
}

/** One line of the collapsed island's rotating summary. */
interface TickerLine { key: string; text: string; tone: AgentState | "idle" }
/** "Good afternoon, Aryan": what the quiet island says. Night owls get a gentler line. */
function greeting(date: Date, name: string | undefined): string {
  const hour = date.getHours();
  const part = hour < 5 ? "Up late" : hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : hour < 22 ? "Good evening" : "Up late";
  return name ? `${part}, ${name}` : part;
}

/** A first name from the user's own About you notes, if it says one plainly. Never guessed. */
function nameFrom(content: string | undefined): string | undefined {
  if (!content) return undefined;
  const match = content.match(/^\s*(?:[-*]\s*)?(?:\*\*)?(?:preferred name|nickname|name)(?:\*\*)?\s*:\s*(?:\*\*)?\s*["']?([^\n"'*]+)/im);
  const name = match?.[1]?.trim().split(/\s+/)[0];
  return name && name.length <= 40 ? name : undefined;
}

/** Ask Promi's most recent reply, as one plain line. */
function lastReply(trajectory: SessionTrajectory | undefined, after = 0): string | undefined {
  const items = trajectory?.items ?? [];
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (!item || item.timestamp < after) return undefined;
    if (item.role !== "assistant") continue;
    const text = item.content.flatMap((part) => part.type === "text" ? [part.text] : []).join(" ").trim();
    if (text) return text;
  }
  return undefined;
}

function plainLine(text: string): string {
  return text.replace(/```[\s\S]*?```/g, " ").replace(/[*_`#>]+/g, "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ").trim();
}

/** Longer than this and a reply would show cut off: say it replied instead. Two lines in the
 * panel; six while answering a question asked from the island. */
const SHORT_REPLY = 110, SHORT_EXCHANGE_REPLY = 320;
/** Rough reading time of a long reply, for its "Read full reply" line. */
function readingTime(text: string): string {
  const minutes = Math.max(1, Math.round(plainLine(text).split(" ").length / 220));
  return `${minutes} min read`;
}

/** The gist of a reply for the narrow pill: its first sentence, cut at a word. */
function gist(text: string, max = 44): string {
  const plain = plainLine(text);
  const first = plain.match(/^.+?[.!?](?=\s|$)/)?.[0] ?? plain;
  if (first.length <= max) return first;
  const cut = first.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:\-–—]+$/, "")}…`;
}

/**
 * Whether a message reads like real work (planning, writing, explaining, several asks at once),
 * which belongs in the full Ask Promi panel, rather than a quick question the island can answer.
 * A guess from the wording only; nothing is sent anywhere to decide.
 */
export function looksComplex(text: string): boolean {
  const value = text.trim();
  if (value.length > 140 || value.includes("\n") || value.includes("```") || /https?:\/\//.test(value)) return true;
  if ((value.match(/[.?!](\s|$)/g) ?? []).length > 2) return true;
  return /\b(explain|compare|plan|draft|write|rewrite|analy[sz]e|research|summari[sz]e|debug|build|create|design|review|refactor|step[- ]by[- ]step|walk me through|help me|figure out|set up|organi[sz]e|brainstorm)\b/i.test(value);
}

function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), active ? 1000 : 60_000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

function StateGlyph({ state }: { state: AgentState | "idle" }) {
  return <span className="island-glyph" data-state={state} aria-hidden="true">
    {state === "unread" ? <Check /> : state === "done" ? <CheckCheck />
      : <AgentMark state={state === "needs" ? "waiting" : state === "working" ? "working" : "idle"} size={16} />}
  </span>;
}

/**
 * The always-visible status island. Collapsed, it says which agents need you or finished; hovered
 * or clicked, it opens into every active agent plus a box that sends straight to Ask Promi.
 */
export function DynamicIsland({ mainChatId, activeChatId, promiOpen = false, onOpenChat, onOpenAskPromi, onOpenChatList }: {
  mainChatId: string | undefined;
  activeChatId: string | undefined;
  /** Ask Promi's conversation is on screen (panel or page), so its news isn't news. */
  promiOpen?: boolean;
  onOpenChat(chatId: string): void;
  onOpenAskPromi(): void;
  onOpenChatList?(): void;
}) {
  const mobile = useMobileLayout();
  const [openGroup, setOpenGroup] = useState<AgentState | undefined>(undefined);
  const connection = useCoreConnection();
  const { data: chatState, isError: chatError } = useQuery({ ...chatStateOptions(connection), select: selectChats });
  const { data: activity, isError: activityError } = useQuery({ ...activityStateOptions(connection), select: selectActivity });
  const activityReady = chatState !== undefined && activity !== undefined;
  const { query: { data: userInfo } } = useUserInfoQuery(connection);
  const userName = nameFrom(userInfo?.content);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const rootRef = useRef<HTMLDivElement>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Keep all chats in the authoritative cache; only human requests cross the background boundary.
  const waiting = useMemo(() => new Set(activity?.waiting), [activity?.waiting]);
  const working = useMemo(() => new Set(chatState?.workingSessionIds), [chatState?.workingSessionIds]);
  const visibleChats = useMemo(() => chatState?.chats.filter(chat => !isBackground(chat) || waiting.has(chat.id)) ?? [],
    [chatState?.chats, waiting]);
  const hasVisibleWork = visibleChats.some(chat => !isBackground(chat) && working.has(chat.id));
  const now = useNow(open || hasVisibleWork);

  // Ask Promi itself: whether it's working, and its latest reply (re-read when a new message lands).
  const promiChat = chatState?.chats.find((chat) => chat.id === mainChatId);
  const promiWorking = mainChatId !== undefined && (chatState?.workingSessionIds.includes(mainChatId) ?? false);
  const { data: promiTrajectory } = useQuery({
    queryKey: ["island", "ask-promi-latest", connection?.httpOrigin, mainChatId, promiChat?.lastMessageAt, promiChat?.lastCompletedAt, promiWorking],
    queryFn: ({ signal }) => fetchSessionTrajectory(connection!, mainChatId!, signal),
    enabled: Boolean(connection && mainChatId && promiChat),
    staleTime: Infinity,
    placeholderData: (previous) => previous,
  });

  // A quick question asked from the island is answered in the island.
  const [exchange, setExchange] = useState<{ text: string; sentAt: number }>();
  const exchangeReply = exchange ? lastReply(promiTrajectory, exchange.sentAt) : undefined;
  useEffect(() => { if (!open) setExchange(undefined); }, [open]);
  const promiLatest = lastReply(promiTrajectory);
  // After a question from here, wait for the answer to it rather than showing the previous one.
  // A question or approval from Promi outranks "thinking": it's waiting on you, not working.
  const promiAsk = mainChatId ? activity?.asks.find((ask) => ask.sessionId === mainChatId) : undefined;
  const promiThinking = !promiAsk && (promiWorking || (exchange !== undefined && exchangeReply === undefined));
  const promiShown = exchange ? exchangeReply : promiLatest;


  const agents = useMemo(() => {
    const list: Agent[] = [];
    let recentDone = 0;
    const byRecency = [...visibleChats].sort((a, b) => finishedAt(b) - finishedAt(a));
    for (const chat of byRecency) {
      // Ask Promi speaks for itself in the summary; agents are the other chats.
      if (chat.archived || chat.kind === "profile") continue;
      let state: AgentState | undefined = waiting.has(chat.id) ? "needs" : working.has(chat.id) ? "working"
        : chat.needsAttention ? "unread" : undefined;
      if (!state && chat.lastCompletedAt !== undefined && now - chat.lastCompletedAt < RECENT_DONE_MS && recentDone < MAX_RECENT_DONE) {
        state = "done";
        recentDone += 1;
      }
      if (!state) continue;
      const operation = activity?.operations.find((item) => item.sessionId === chat.id);
      list.push({ chat, state, ...(operation ? { operation: { label: operation.label, startedAt: operation.startedAt } } : {}) });
    }
    return list;
  }, [activity, working, waiting, visibleChats, now]);

  const counts = useMemo(() => {
    const result: Record<AgentState, number> = { needs: 0, unread: 0, working: 0, done: 0 };
    for (const agent of agents) result[agent.state] += 1;
    return result;
  }, [agents]);
  const head = headline(counts);
  const secondary = head.tone === "needs" && counts.unread ? `${counts.unread} done`
    : (head.tone === "needs" || head.tone === "unread") && counts.working ? `${counts.working} working` : undefined;
  const live = agents.filter((agent) => agent.state !== "done");

  // Collapsed, the island shows one line: the most important thing, never a rotation.
  // 0. Promi itself, when its own conversation isn't open and it has something for you.
  // 1. Chats waiting on your approval. 2. Chats with replies to review. 3. A greeting.
  // The chat you're looking at doesn't count: you can already see it.
  const promiUnread = (promiChat?.needsAttention ?? false) || (promiChat?.unreadCount ?? 0) > 0;
  // Something new from Promi: its row shows the reply in full. Otherwise one quiet line.
  const promiHasNews = exchange !== undefined || (!promiOpen && (promiAsk !== undefined || promiThinking || promiUnread));
  const promiLine = promiOpen ? undefined : promiAsk ? "Promi needs your OK" : promiWorking ? "Promi is thinking…"
    : promiUnread && promiLatest ? plainLine(promiLatest).length > SHORT_REPLY ? "Promi replied" : gist(promiLatest) : undefined;
  const elsewhere = (chat: ChatMetadata) => !chat.archived && chat.kind !== "profile" && chat.id !== activeChatId;
  const approvals = visibleChats.filter((chat) => elsewhere(chat) && waiting.has(chat.id)).length;
  const reviews = visibleChats.filter((chat) => elsewhere(chat) && chat.needsAttention && !waiting.has(chat.id)).length;
  const line: TickerLine = promiLine ? { key: "promi", tone: promiAsk ? "needs" : promiWorking ? "working" : "unread", text: promiLine }
    : approvals ? { key: "needs", tone: "needs", text: `${plural(approvals, "chat needs", "chats need")} your approval` }
    : reviews ? { key: "unread", tone: "unread", text: `${plural(reviews, "chat needs", "chats need")} review` }
    : { key: "idle", tone: "idle", text: greeting(new Date(now), userName) };
  const ticker: TickerLine[] = [line];
  const tick = 0;

  // A quick pop whenever something new lands, so a change is noticed without reading.
  const signature = `${counts.needs}:${counts.unread}`;
  const [bump, setBump] = useState(0);
  const previousSignature = useRef(signature);
  useEffect(() => {
    if (previousSignature.current === signature) return;
    const [needs, unread] = previousSignature.current.split(":").map(Number);
    previousSignature.current = signature;
    if (counts.needs > (needs ?? 0) || counts.unread > (unread ?? 0)) setBump((value) => value + 1);
  }, [counts.needs, counts.unread, signature]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: globalThis.KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("pointerdown", onPointer); document.removeEventListener("keydown", onKey); };
  }, [open]);

  const schedule = (next: boolean, delay: number) => {
    clearTimeout(hoverTimer.current);
    hoverTimer.current = setTimeout(() => {
      // Never fold away under someone who is typing.
      if (!next && (draft.trim() || rootRef.current?.contains(document.activeElement))) return;
      setOpen(next);
    }, delay);
  };
  useEffect(() => () => clearTimeout(hoverTimer.current), []);

  const send = async () => {
    const text = draft.trim();
    if (!text || !connection || !mainChatId || sending) return;
    const complex = looksComplex(text);
    setSending(true);
    setError(undefined);
    try {
      const sentAt = Date.now();
      await submitSessionMessage(connection, mainChatId, text, []);
      setDraft("");
      if (complex) {
        // Real work goes where there's room for it: the Ask Promi panel, already showing this message.
        setExchange(undefined);
        setOpen(false);
        onOpenAskPromi();
      } else {
        setExchange({ text, sentAt });
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not send");
    } finally {
      setSending(false);
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    }
  };

  // Needs your approval: asking a question. Needs review: unread. Earlier: any other chat with a message in the last day, read or not.
  const panelItems = useMemo(() => {
    const items: PanelItem[] = [];
    let today = 0;
    const byRecency = [...visibleChats].sort((a, b) => b.lastMessageAt - a.lastMessageAt);
    for (const chat of byRecency) {
      // Ask Promi has its own panel; the island lists only other chats.
      if (chat.archived || chat.kind === "profile") continue;
      const isWorking = !isBackground(chat) && working.has(chat.id);
      // Don't move a surfaced background request into Earlier just because it was opened.
      const onScreen = !isBackground(chat) && chat.id === activeChatId;
      let section: PanelSection | undefined = onScreen ? undefined : waiting.has(chat.id) ? "needs" : chat.needsAttention ? "review" : undefined;
      if (!section && (isWorking || now - chat.lastMessageAt < TODAY_MS) && today < MAX_TODAY) { section = "today"; today += 1; }
      if (!section) continue;
      const operation = activity?.operations.find((item) => item.sessionId === chat.id);
      items.push({ chat, section, working: isWorking, ...(operation ? { operation: { label: operation.label, startedAt: operation.startedAt } } : {}) });
    }
    return items;
  }, [activity, activeChatId, working, waiting, visibleChats, now]);
  const focusSection = mobile && openGroup ? SECTION_FOR_STATE[openGroup] : undefined;
  const sections = PANEL_SECTIONS.filter((section) => !focusSection || section.id === focusSection)
    .map((section) => ({ ...section, items: panelItems.filter((item) => item.section === section.id) }))
    .filter((section) => section.items.length > 0);
  let row = 0;

  return <div ref={rootRef} className="island-anchor" data-semantic-id="dynamic-island" data-testid="dynamic-island" data-open={open}
    onPointerEnter={(event) => { if (!mobile && event.pointerType === "mouse") schedule(true, 110); }}
    onPointerLeave={(event) => { if (!mobile && event.pointerType === "mouse") schedule(false, 180); }}>
    <motion.div className="island" data-tone={head.tone} layout transition={SPRING}
      style={{ borderRadius: open ? 28 : 999 }}>
      <AnimatePresence initial={false} mode="popLayout">
        {open ? <motion.div key="open" className="island-panel" role="dialog" aria-label="Agents"
          initial={{ opacity: 0, scale: 0.98 }} animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.06 } }} transition={{ duration: 0.14, ease: EASE, delay: 0.02 }}>
          {mobile ? <div className="island-panel-head">
            <StateGlyph state={head.tone} />
            <strong>{focusSection ? PANEL_SECTIONS.find((section) => section.id === focusSection)?.label : "Activity"}</strong>
            {mobile && openGroup ? <Button unstyled className="island-all" onClick={() => setOpenGroup(undefined)}>All</Button> : null}
            {mobile ? <Button unstyled className="island-close" aria-label="Close activity" onClick={() => {
              setOpen(false);
              requestAnimationFrame(() => rootRef.current?.querySelector<HTMLButtonElement>(".mobile-status-island")?.focus({ preventScroll: true }));
            }}><X aria-hidden="true" /></Button> : null}
            {agents.length ? <span className="island-counts">
              {STATES.map((state) => counts[state] ? <span key={state} data-state={state} title={SECTION_LABEL[state]}>{counts[state]}</span> : null)}
            </span> : null}
          </div> : null}
          {/* Promi's latest word, short; click for the whole conversation. Chats below, reply box last. */}
          {mainChatId && !focusSection ? <Button unstyled type="button" className="island-promi" data-news={promiHasNews || undefined} data-semantic-id="island-promi-latest"
            data-thinking={promiThinking || undefined} data-asking={promiAsk ? true : undefined} data-exchange={exchange ? true : undefined}
            aria-label="Open Promi" onClick={() => { setOpen(false); onOpenAskPromi(); }}>
            <span className="island-promi-avatar"><AgentMark state={promiAsk ? "waiting" : promiThinking ? "thinking" : "idle"} size={22} /></span>
            <span className="island-promi-text">
              {exchange ? <span className="island-promi-you">You: {exchange.text}</span> : null}
              {promiAsk ? <span className="island-promi-ask"><CircleHelp aria-hidden="true" />{promiAsk.title ? `Needs your OK: ${plainLine(promiAsk.title)}` : "Needs your OK"}</span>
                : promiThinking ? <span className="island-promi-wait">Promi is thinking…</span>
                : !promiShown ? <span className="island-promi-reply">Hi! Ask me anything.</span>
                // Nothing new: its last word as one quiet line, a way back into the conversation.
                : !promiHasNews ? <span className="island-promi-reply" data-quiet="true">{plainLine(promiShown)}</span>
                : plainLine(promiShown).length <= (exchange ? SHORT_EXCHANGE_REPLY : SHORT_REPLY)
                  ? <span className="island-promi-reply">{plainLine(promiShown)}</span>
                  // Too long to show whole: its opening line, then where to read the rest.
                  : <>
                    <span className="island-promi-reply" data-long="true">{gist(promiShown, 90)}</span>
                    <span className="island-promi-more">Read full reply · {readingTime(promiShown)}
                      {promiChat?.lastCompletedAt ? ` · ${ago(now - promiChat.lastCompletedAt)}` : ""}</span>
                  </>}
            </span>
            <ChevronRight className="island-promi-chevron" aria-hidden="true" />
          </Button> : null}
          {/* No other chats today: say hello under Promi's row rather than leave a bare box. */}
          {activityReady && !focusSection && !sections.length ? <div className="island-quiet" data-semantic-id="island-quiet">
            <strong>{greeting(new Date(now), userName)}</strong>
            <span>You're all caught up.</span>
          </div> : null}
          {!activityReady ? <p className="island-empty">{chatError || activityError ? "Activity is unavailable. Try again when connected." : "Loading chat activity…"}</p> : !sections.length ? null : <div className="island-list">
            {sections.map((section) => <section key={section.id} className="island-section" data-section={section.id}>
              <h4>{section.label}</h4>
              {section.items.map((item) => {
                const glyph: AgentState | undefined = item.section === "needs" ? "needs" : item.working ? "working" : item.section === "review" ? "unread" : undefined;
                return <motion.button key={item.chat.id} type="button" className="island-agent island-row" title={itemSubtitle(item, now)}
                  data-state={glyph ?? "today"} data-active={item.chat.id === activeChatId}
                  initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.14, ease: EASE, delay: 0.03 + Math.min(row++, 10) * 0.015 }}
                  onClick={() => { setOpen(false); onOpenChat(item.chat.id); }}>
                  <span className="island-row-dot" data-state={glyph ?? "today"} aria-hidden="true" />
                  <span className="island-row-title">{item.chat.kind === "profile" ? "Promi" : item.chat.title}</span>
                  <ChevronRight className="island-row-chevron" aria-hidden="true" />
                </motion.button>;
              })}
            </section>)}
          </div>}
          {!mobile ? <form className="island-ask" onSubmit={(event) => { event.preventDefault(); void send(); }}>
            <textarea rows={1} value={draft} placeholder="Promi" aria-label="Message Promi"
              disabled={!mainChatId || sending} onChange={(event) => { setDraft(event.target.value); setError(undefined); }} onKeyDown={onKeyDown} />
            <button type="submit" className="island-ask-send" aria-label="Send to Promi" disabled={!draft.trim() || !mainChatId || sending}>
              {sending ? <LoaderCircle className="spin" aria-hidden="true" /> : <ArrowUp aria-hidden="true" />}
            </button>
          </form> : null}
          {error ? <p className="island-error" role="alert">{error}</p> : null}
          {mobile ? <div className="island-mobile-actions">
            {onOpenChatList ? <Button unstyled className="island-open-chats" onClick={() => { setOpen(false); onOpenChatList(); }}><PanelLeft aria-hidden="true" />All chats</Button> : null}
            <Button unstyled className="island-open-chats" data-primary="true" disabled={!mainChatId} onClick={() => { setOpen(false); onOpenAskPromi(); }}><AgentMark state="idle" size={16} />Promi</Button>
          </div> : null}
        </motion.div>
          : mobile ? <motion.div key="mobile-statuses" className="mobile-island-cluster"
              initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} role="group" aria-label="Chat activity">
              {activityReady && live.length > 0 ? STATES.filter(state => state !== "done" && counts[state] > 0).map(state => <Button unstyled
                key={state} type="button" className="mobile-status-island" data-state={state} aria-expanded={false}
                aria-label={`${SECTION_LABEL[state]}: ${counts[state]}. Show chats`}
                onClick={() => { clearTimeout(hoverTimer.current); setOpenGroup(state); setOpen(true); }}>
                <StateGlyph state={state} />
                <span>{state === "needs" ? "Needs you" : state === "unread" ? "Unread" : state === "working" ? "Working" : "Done"}</span>
                <b>{counts[state]}</b>
              </Button>) : <Button unstyled type="button" className="mobile-status-island" aria-expanded={false}
                onClick={() => { setOpenGroup(undefined); setOpen(true); }}>
                <StateGlyph state="idle" /><span>{activityReady ? counts.done ? "All caught up" : "All quiet" : chatError || activityError ? "Activity unavailable" : "Loading activity…"}</span>
              </Button>}
            </motion.div>
          : <motion.button key="closed" type="button" className="island-pill" aria-expanded={false}
            aria-label={`${line.text}. Show agents`}
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.05 } }}
            transition={{ duration: 0.12 }}
            onClick={() => { clearTimeout(hoverTimer.current); setOpen(true); }}>
            <motion.span key={`glyph-${bump}`} className="island-bump"
              initial={bump ? { scale: 0.4 } : false} animate={{ scale: 1 }} transition={{ type: "spring", stiffness: 700, damping: 16 }}>
              <StateGlyph state={line.tone} />
            </motion.span>
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.span key={`${line.key}:${line.text}`} className="island-label island-ticker" data-tone={line.tone}
                initial={{ opacity: 0, y: 8, filter: "blur(2px)" }} animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                exit={{ opacity: 0, y: -8, filter: "blur(2px)" }} transition={{ duration: 0.22, ease: EASE }}>
                {line.text}
              </motion.span>
            </AnimatePresence>
            {ticker.length > 1 ? <span className="island-ticker-dots" aria-hidden="true">
              {ticker.map((item, index) => <span key={item.key} data-current={index === tick % ticker.length} />)}
            </span> : null}
          </motion.button>}
      </AnimatePresence>
    </motion.div>
  </div>;
}
