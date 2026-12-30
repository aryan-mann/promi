import {
  ChatClient,
  ChatSession,
  type ChatSessionState,
  createWebSocketTransportFactory,
  listCommands,
  replaySession as replaySessionRequest,
  rewindSessionInput as rewindSessionRequest,
  submitSessionMessage,
} from "@promi/client";
import type { AppInteractionResponse, ChatMetadata, CoreActivityState, CoreConnection, SessionImage } from "@promi/protocol";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, Maximize2, Pin, PinOff, X } from "lucide-react";
import { AnimatePresence, motion, useDragControls, useReducedMotion } from "motion/react";
import { createContext, type CSSProperties, useSyncExternalStore, type PointerEvent as ReactPointerEvent, type ReactNode, use, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { CanvasActionsProvider } from "../canvas/actions.js";
import type { ComposerDraft } from "../composer-draft.js";
import { conversationTurnCosts } from "../conversation-costs.js";
import type { ModelOption } from "../model-options.js";
import { subscribeToRemoteState } from "../remote-state-subscription.js";
import { mightHaveSessionHistory, useSessionHistory } from "../session-history-query.js";
import { useMobileLayout } from "../use-mobile-layout.js";
import { Composer, type ComposerDisabledReason } from "./Composer.js";
import { usePickingLifetime } from "../picking/pick-session.js";
import { ComposerChipStrip, ComposerOverlay } from "./ComposerOverlay.js";
import { ConversationViewReceipt } from "./ConversationViewReceipt.js";
import { ExtensionUiPanels } from "./ExtensionUi.js";
import { PeekHeaderActions, PeekIsland, PeekIslandButton, type PeekIslandState, usePeekIsland } from "./PeekIsland.js";
import { PendingWork } from "./PendingWork.js";
import { RecoveredDraftBanner, useRecoveredDraftOffer } from "./RecoveredDraftOffer.js";
import { SubscriptionChip } from "./SubscriptionChip.js";
import { Transcript } from "./Transcript.js";
import { WorkExpansionProvider } from "./WorkExpansion.js";
import { ReadAloudProvider } from "../voice/read-aloud.js";
import { Button } from "./ui/button.js";
import { AgentMark } from "./AgentMark.js";

const SPRING = { type: "spring", stiffness: 520, damping: 44, mass: 0.8 } as const;
const INSTANT = { duration: 0 } as const;
/** Opening settles in (ease-out, no overshoot); closing is quicker, like every peek. */
const FLOAT_IN = { duration: 0.24, ease: [0.22, 1, 0.36, 1] } as const;
const FLOAT_OUT = { duration: 0.14, ease: [0.2, 0.8, 0.2, 1] } as const;

/** Pinned, the panel docks beside the page and pushes it over; unpinned, it floats above it. Per device. */
const PIN_KEY = "promi-ask-promi-pinned";
const pinListeners = new Set<() => void>();
function readPinned(fallback: boolean): boolean {
  try { const saved = localStorage.getItem(PIN_KEY); return saved === null ? fallback : saved === "true"; } catch { return fallback; }
}
function setPinned(next: boolean) {
  try { localStorage.setItem(PIN_KEY, String(next)); } catch { /* the choice just won't be remembered */ }
  for (const listener of pinListeners) listener();
}
function useAskPromiPinned(fallback = false): boolean {
  return useSyncExternalStore((listener) => { pinListeners.add(listener); return () => { pinListeners.delete(listener); }; }, () => readPinned(fallback), () => fallback);
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : "Something went wrong";
}

/**
 * Main Chat's own live view. It uses a second connection, so it never takes over the page's
 * conversation: the core allows one attachment per connection and any number of viewers per chat.
 */
function useMainChatSession(connection: CoreConnection | undefined, chatId: string | undefined) {
  const [state, setState] = useState<ChatSessionState>();
  const [error, setError] = useState<string>();
  const [generation, setGeneration] = useState(0);
  const remoteRef = useRef<ChatSession | undefined>(undefined);

  useEffect(() => {
    if (!connection || !chatId) return;
    let cancelled = false;
    let retry: number | undefined;
    let unsubscribe = () => {};
    const reconnect = (delay: number) => {
      if (cancelled || retry !== undefined) return;
      retry = window.setTimeout(() => setGeneration((value) => value + 1), delay);
    };
    const client = new ChatClient({ serverId: connection.serverId, transport: createWebSocketTransportFactory(connection) });
    const offConnection = client.onConnectionStateChange((change) => {
      if (change.state === "disconnected") reconnect(1500);
    });
    void (async () => {
      try {
        await client.connect();
        if (cancelled) return;
        const remote = await ChatSession.open(client, chatId);
        if (cancelled) { await remote.dispose().catch(() => {}); return; }
        remoteRef.current = remote;
        setState(remote.state);
        setError(undefined);
        unsubscribe = subscribeToRemoteState(remote, setState);
      } catch (cause) {
        if (cancelled) return;
        setError(errorMessage(cause));
        reconnect(3000);
      }
    })();
    return () => {
      cancelled = true;
      window.clearTimeout(retry);
      offConnection();
      unsubscribe();
      const remote = remoteRef.current;
      remoteRef.current = undefined;
      setState(undefined);
      void (remote ? remote.dispose().catch(() => {}) : Promise.resolve()).finally(() => { void client.dispose(); });
    };
  }, [connection, chatId, generation]);

  return { state: state?.snapshot.id === chatId ? state : undefined, error, remoteRef };
}

/** Wide enough for a real conversation, never more than a third of the window. */
function columnWidth(): number {
  return Math.round(Math.min(440, Math.max(340, window.innerWidth * 0.3)));
}
function useColumnWidth(): number {
  const [width, setWidth] = useState(() => columnWidth());
  useEffect(() => {
    const update = () => setWidth(columnWidth());
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return width;
}

/** Where the one Ask Promi panel is shown: beside the page or in Canvas. */
type AskPromiHost = "shell" | "canvas";

interface AskPromiBodyProps {
  connection: CoreConnection | undefined;
  appState: { metadata: ChatMetadata | undefined; activity: CoreActivityState | undefined } | undefined;
  mainChatId: string | undefined;
  models: readonly ModelOption[];
  modelReady: boolean;
  onClose(): void;
  /** Leave the current page for the full-screen Ask Promi conversation. */
  onExpand(): void;
  onRespond(response: AppInteractionResponse): Promise<void>;
}

interface AskPromiContextValue extends AskPromiBodyProps {
  /** The host showing the panel now (undefined while closed or between hosts). */
  host: AskPromiHost | undefined;
  /** The host whose content may still render: the open one, or the one animating closed. */
  shown: AskPromiHost | undefined;
  /** Whether the panel can be opened at all here (not while the page itself is Ask Promi). */
  available: boolean;
  open: boolean;
  onOpen(): void;
  setCanvasVisible(visible: boolean): void;
  /** A page's right rail is mounted: Promi opens inside it instead of as a separate column. */
  railHosted: boolean;
  setRailHosted(hosted: boolean): void;
  session: ReturnType<typeof useMainChatSession>;
  /** True once per explicit open, so moving between hosts never steals focus. */
  takeFocusRequest(): boolean;
}

const AskPromiContext = createContext<AskPromiContextValue | undefined>(undefined);

/**
 * Owns the one Main Chat connection for the panel and decides where the panel lives.
 * Exactly one composer ever exists.
 */
export function AskPromiProvider({ children, open, pageIsMainChat, onOpen, ...body }: AskPromiBodyProps & {
  children: ReactNode;
  open: boolean;
  /** The page is already the full-screen Ask Promi conversation, which has its own composer. */
  pageIsMainChat: boolean;
  onOpen(): void;
}) {
  const available = body.mainChatId !== undefined && !pageIsMainChat;
  const [canvasVisible, setCanvasVisible] = useState(false);
  const [railHosted, setRailHosted] = useState(false);
  // An island (a Canvas tab, or a page's right rail) hosts the panel in its peek; otherwise it is the shell column.
  const wanted: AskPromiHost | undefined = !available ? undefined
    : canvasVisible ? "canvas" : open ? railHosted ? "canvas" : "shell" : undefined;
  const [placement, setPlacement] = useState<{ host?: AskPromiHost; last?: AskPromiHost }>({ host: wanted, last: wanted });
  useEffect(() => {
    setPlacement((current) => {
      if (current.host === wanted) return current;
      // Moving between hosts takes two commits: the old composer unmounts and saves its draft
      // (text, images and files) before the new one mounts and reads it back.
      const leaving = current.host ?? current.last;
      if (wanted && leaving && leaving !== wanted) return {};
      return { host: wanted, last: wanted ?? current.host };
    });
  }, [wanted, placement.host]);

  // Keep the connection briefly after closing so the closing animation still shows the chat.
  const [lingering, setLingering] = useState(false);
  useEffect(() => {
    if (wanted) { setLingering(true); return; }
    const timer = window.setTimeout(() => setLingering(false), 800);
    return () => window.clearTimeout(timer);
  }, [wanted]);
  const session = useMainChatSession(body.connection, wanted || lingering ? body.mainChatId : undefined);

  const focusRequest = useRef(false);
  useEffect(() => { focusRequest.current = open; }, [open]);
  const takeFocusRequest = useCallback(() => {
    const requested = focusRequest.current;
    focusRequest.current = false;
    return requested;
  }, []);

  const value = useMemo<AskPromiContextValue>(() => ({
    ...body, host: placement.host, shown: placement.host ?? placement.last, available, open, onOpen, setCanvasVisible, railHosted, setRailHosted, session, takeFocusRequest,
  }), [body.appState, body.connection, body.mainChatId, body.modelReady, body.models, body.onClose, body.onExpand, body.onRespond, // eslint-disable-line react-hooks/exhaustive-deps
    placement.host, placement.last, available, open, onOpen, railHosted, session, takeFocusRequest]);
  return <AskPromiContext value={value}>{children}</AskPromiContext>;
}

function useAskPromi(): AskPromiContextValue | undefined {
  return use(AskPromiContext);
}

/** Whether Promi is open beside the page, for side panels that take turns with it. */
export function useAskPromiBesidePage(): { open: boolean; close(): void } | undefined {
  const context = useAskPromi();
  return context ? { open: context.open && context.available, close: context.onClose } : undefined;
}

/**
 * Ask Promi beside whatever page is open. Desktop: a column at the right edge of the shell, outside
 * any page (the page's own canvas stays inside the page). Mobile: a sheet over the page.
 */
export function AskPromiPanel({ besidePage = false }: { besidePage?: boolean }) {
  return <AskPromiSurface besidePage={besidePage} />;
}

const noPagePeek = (_value: string): _value is never => false;

/**
 * The workspace right rail on pages without a conversation-scoped Canvas. Promi opens inside it,
 * as its peek, so the page shows one right-hand surface rather than a rail beside a separate panel.
 * Whether it is open stays with the Ask Promi owner (⌘J and the activity island open it here too).
 */
export function WorkspacePromiRail({ children }: { children: ReactNode }) {
  const context = useAskPromi();
  const setRailHosted = context?.setRailHosted;
  useLayoutEffect(() => {
    if (!setRailHosted) return;
    setRailHosted(true);
    return () => setRailHosted(false);
  }, [setRailHosted]);
  const base = usePeekIsland({ storageKey: "promi-page-rail", isPeek: noPagePeek });
  const pinned = useAskPromiPinned(true);
  const active = context?.open === true;
  const openPromi = context?.onOpen;
  const closePromi = context?.onClose;
  const rail = useMemo<PeekIslandState<"promi">>(() => ({
    ...base,
    peek: active ? "promi" : undefined,
    pinned,
    open: () => openPromi?.(),
    close: () => closePromi?.(),
    reset: () => closePromi?.(),
    dismiss: () => { if (!pinned) closePromi?.(); },
    toggle: () => active ? closePromi?.() : openPromi?.(),
    setPinned,
    hoverOpen: () => {},
    hoverClose: () => {},
  }), [base, active, pinned, openPromi, closePromi]);
  return <div className="canvas-island-host workspace-page-with-rail">
    <div className="canvas-island-page">{children}</div>
    {context?.available ? <PeekIsland state={rail} side="right" label="Workspace tools" panelLabel="Promi" testId="workspace-right-rail"
      actions={<Button unstyled type="button" className="peek-island-action" aria-label="Close Promi" title="Close"
        onClick={() => closePromi?.()}><X aria-hidden="true" /></Button>}
      buttons={<PeekIslandButton label="Promi" kind="promi" active={active} pinned={pinned}
        onClick={() => rail.toggle("promi")} onActivate={() => rail.toggle("promi")} onHover={() => {}}><AgentMark state="idle" size={20} /></PeekIslandButton>}>
      <AskPromiCanvas visible={active} />
    </PeekIsland> : null}
  </div>;
}

/** The same Main Chat as a Canvas tab. A hidden tab neither takes focus nor acquires a connection. */
export function AskPromiCanvas({ visible }: { visible: boolean }) {
  const context = useAskPromi();
  const setCanvasVisible = context?.setCanvasVisible;
  useEffect(() => {
    if (!visible || !setCanvasVisible) return;
    setCanvasVisible(true);
    return () => setCanvasVisible(false);
  }, [visible, setCanvasVisible]);
  if (!visible || context?.host !== "canvas") return null;
  return <div className="ask-promi-canvas" data-semantic-id="ask-promi-panel" data-flash="ask-promi">
    <PeekHeaderActions>
      <Button unstyled type="button" className="peek-island-action" aria-label="Go to Main Chat" title="Go to Main Chat"
        onClick={context.onExpand}><ArrowUpRight aria-hidden="true" /></Button>
    </PeekHeaderActions>
    {/* Links in Main Chat must not inherit the neighboring chat’s Canvas capability. */}
    <CanvasActionsProvider value={undefined}><PanelConversation host="canvas" context={context} /></CanvasActionsProvider>
  </div>;
}

function AskPromiSurface({ besidePage }: { besidePage: boolean }) {
  const context = useAskPromi();
  const mobile = useMobileLayout();
  const reduceMotion = useReducedMotion() ?? false;
  const drag = useDragControls();
  const width = useColumnWidth();
  // A page's right rail hosts Promi itself; never show the shell column beside it, even for a frame.
  const open = context?.host === "shell" && !context.railHosted;
  const onClose = context?.onClose;

  useEffect(() => {
    if (!open || !mobile || !onClose) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !event.defaultPrevented) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mobile, onClose, open]);
  if (!context || !onClose) return null;

  if (mobile) {
    return <AnimatePresence>
      {open ? <motion.div key="scrim" className="ask-promi-sheet-scrim" aria-hidden="true"
        initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
        transition={reduceMotion ? INSTANT : { duration: 0.18 }} onClick={onClose} /> : null}
      {open ? <motion.aside key="sheet" className="ask-promi-panel" data-placement="sheet" data-host="shell"
        data-semantic-id="ask-promi-panel" data-testid="ask-promi-panel" data-flash="ask-promi" aria-label="Promi" role="dialog" aria-modal="false"
        initial={{ y: "100%" }} animate={{ y: 0 }} exit={{ y: "100%" }}
        transition={reduceMotion ? INSTANT : SPRING}
        drag="y" dragListener={false} dragControls={drag} dragConstraints={{ top: 0, bottom: 0 }} dragElastic={{ top: 0, bottom: 0.6 }}
        onDragEnd={(_, info) => { if (info.offset.y > 120 || info.velocity.y > 600) onClose(); }}>
        <PanelBody host="shell" onHeadPointerDown={(event) => drag.start(event)} />
      </motion.aside> : null}
    </AnimatePresence>;
  }

  return <FloatingSurface open={open} width={width} reduceMotion={reduceMotion} besidePage={besidePage} />;
}

/**
 * Desktop: Ask Promi as a floating panel, the same surface as the side peeks. It slides in from the
 * right and settles; pinned, a spacer in the page's row makes room so it sits beside the page instead.
 */
function FloatingSurface({ open, width, reduceMotion, besidePage }: { open: boolean; width: number; reduceMotion: boolean; besidePage: boolean }) {
  const pinned = useAskPromiPinned(besidePage);
  // Floating, it takes the far right; the canvas island steps left to sit beside it (pinned, the spacer does that).
  const offset = open && !pinned ? width + 12 : 0;
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--ask-promi-offset", `${offset}px`);
    return () => { root.style.removeProperty("--ask-promi-offset"); };
  }, [offset]);
  return <>
    <motion.div className="ask-promi-spacer" aria-hidden="true" initial={false}
      animate={{ width: open && pinned ? width + 12 : 0 }} transition={reduceMotion ? INSTANT : SPRING} />
    <AnimatePresence initial={false}>
      {open ? <motion.aside key="float" className="ask-promi-panel" data-placement="float" data-host="shell" data-pinned={pinned}
        data-semantic-id="ask-promi-panel" data-testid="ask-promi-panel" data-flash="ask-promi" aria-label="Promi"
        style={{ width, "--ask-promi-panel-width": `${width}px` } as CSSProperties}
        initial={{ opacity: 0, x: 28, scale: 0.98 }} animate={{ opacity: 1, x: 0, scale: 1 }}
        exit={{ opacity: 0, x: 18, scale: 0.985, transition: reduceMotion ? INSTANT : FLOAT_OUT }}
        transition={reduceMotion ? INSTANT : FLOAT_IN}>
        <PanelBody host="shell" defaultPinned={besidePage} />
      </motion.aside> : null}
    </AnimatePresence>
  </>;
}

/** Renders only in the host that currently owns the panel, so there is never a second composer. */
function PanelBody({ host, onHeadPointerDown, defaultPinned }: { host: AskPromiHost; defaultPinned?: boolean; onHeadPointerDown?: (event: ReactPointerEvent) => void }) {
  const context = useAskPromi();
  if (!context || context.shown !== host) return null;
  return <PanelConversation defaultPinned={defaultPinned} host={host} context={context} onHeadPointerDown={onHeadPointerDown} />;
}

/** Don't pull focus out of a field the person is typing in (a secret field, say) into the chat. */
function typingElsewhere(panel: HTMLElement | null): boolean {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || panel?.contains(active)) return false;
  return active instanceof HTMLInputElement || active.isContentEditable
    || (active instanceof HTMLTextAreaElement && active.closest(".settings-panel") !== null);
}

function PanelConversation({ host, context, onHeadPointerDown, defaultPinned }: {
  defaultPinned?: boolean;
  host: AskPromiHost;
  context: AskPromiContextValue;
  onHeadPointerDown?: (event: ReactPointerEvent) => void;
}) {
  const { connection, appState, mainChatId, models, modelReady, onClose, onExpand, onRespond, session, takeFocusRequest } = context;
  const { state, error, remoteRef } = session;
  const [notice, setNotice] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const [draft, setDraft] = useState<ComposerDraft>();
  const draftId = useRef(0);
  const bodyRef = useRef<HTMLDivElement>(null);

  const { metadata, activity } = appState ?? {};
  usePickingLifetime(mainChatId);
  const interactions = useMemo(() => activity?.interactions.filter((item) => item.sessionId === mainChatId) ?? [], [activity?.interactions, mainChatId]);
  const operations = useMemo(() => activity?.operations.filter((item) => item.sessionId === mainChatId) ?? [], [activity?.operations, mainChatId]);
  const markers = useMemo(() => (mainChatId ? activity?.conversationMarkers[mainChatId] : undefined) ?? [], [activity?.conversationMarkers, mainChatId]);
  const notices = useMemo(() => activity?.notices.filter((item) => item.sessionId === mainChatId && item.expiresAt > Date.now()) ?? [], [activity?.notices, mainChatId]);
  const contextUsage = mainChatId ? activity?.contextUsage[mainChatId] : undefined;

  const transcript = useMemo(() => state?.transcript ?? [], [state?.transcript]);
  const history = useSessionHistory(mainChatId, markers, Boolean(state), transcript[0]?.id,
    Boolean(state) && mightHaveSessionHistory(transcript, metadata?.messageCount ?? 0), transcript);
  const phase = state?.snapshot.phase;
  const busy = (phase !== undefined && phase !== "idle") || submitting;
  const model = state?.snapshot.model;
  const modelRef = model ? `${model.provider}/${model.id}` : undefined;
  const costHistory = useMemo(() => conversationTurnCosts(transcript), [transcript]);
  const extensionGeneration = state?.snapshot.extensionGeneration;
  const { data: commands = [] } = useQuery({
    queryKey: ["session-commands", connection?.httpOrigin, mainChatId, extensionGeneration],
    queryFn: async () => (connection && mainChatId ? listCommands(connection, mainChatId) : []),
    enabled: Boolean(connection && mainChatId),
    staleTime: 30_000,
  });

  // Land in the field after an explicit open, not after moving hosts or out of a field in use.
  useEffect(() => {
    if (!state || !takeFocusRequest()) return;
    const frame = requestAnimationFrame(() => {
      if (typingElsewhere(bodyRef.current)) return;
      bodyRef.current?.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]')?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [Boolean(state)]); // eslint-disable-line react-hooks/exhaustive-deps

  const send = useCallback(async (text: string, images: readonly SessionImage[]) => {
    // The recipient is fixed to Main Chat here; it can never follow page navigation.
    const recipient = mainChatId;
    if (!recipient || !connection) return false;
    setSubmitting(true);
    try {
      const remote = remoteRef.current;
      if (images.length === 0 && remote?.id === recipient && remote.attached) await remote.submit(text);
      else await submitSessionMessage(connection, recipient, text, images);
      return true;
    } catch (cause) {
      setNotice(errorMessage(cause));
      return false;
    } finally {
      setSubmitting(false);
    }
  }, [connection, mainChatId, remoteRef]);

  const stop = useCallback(() => {
    void remoteRef.current?.abort().catch((cause: unknown) => setNotice(errorMessage(cause)));
  }, [remoteRef]);

  const rewind = useCallback((messageId: string) => {
    if (!connection || !mainChatId) return;
    void rewindSessionRequest(connection, mainChatId, messageId).then((restored) => {
      draftId.current += 1;
      setDraft({ id: draftId.current, text: restored.text, images: restored.images });
    }, (cause: unknown) => setNotice(errorMessage(cause)));
  }, [connection, mainChatId]);
  const replay = useCallback((messageId: string, ref: string) => {
    const separator = ref.indexOf("/");
    if (!connection || !mainChatId || separator <= 0) return;
    void replaySessionRequest(connection, mainChatId, messageId, { provider: ref.slice(0, separator), id: ref.slice(separator + 1) })
      .catch((cause: unknown) => setNotice(errorMessage(cause)));
  }, [connection, mainChatId]);
  const copy = useCallback((text: string) => {
    void navigator.clipboard?.writeText(text).catch(() => setNotice("Could not copy this response"));
  }, []);
  // Unsent text from the retired mobile Ask Promi field: offered, never sent or written over a draft.
  const recovered = useRecoveredDraftOffer(mainChatId);
  const { take: takeRecovered, applied: recoveredApplied } = recovered;
  const restoreRecoveredDraft = useCallback(() => {
    draftId.current += 1;
    const text = takeRecovered(draftId.current);
    if (text) setDraft({ id: draftId.current, text, mode: "append" });
  }, [takeRecovered]);
  const draftApplied = useCallback((id: number) => {
    setDraft((current) => (current?.id === id ? undefined : current));
    recoveredApplied(id);
  }, [recoveredApplied]);

  const disabledReason: ComposerDisabledReason | undefined = !state
    ? "opening"
    : interactions.length > 0 && !busy
      ? "interaction"
      : submitting
        ? "submitting"
        : !modelReady && !busy
          ? "model"
          : undefined;
  const status = interactions.length > 0 ? "Waiting for you" : busy ? "Working…" : undefined;

  // Its own voice and expand state: the page's conversation keeps its own.
  return <ReadAloudProvider><WorkExpansionProvider sessionId={mainChatId}><div ref={bodyRef} className="ask-promi-panel-inner">
    {host !== "canvas" ? <header className="ask-promi-panel-head" onPointerDown={onHeadPointerDown}>
      {onHeadPointerDown ? <span className="ask-promi-panel-grip" aria-hidden="true" /> : null}
      <span className="ask-promi-panel-mark" aria-hidden="true"><AgentMark state={interactions.length > 0 ? "waiting" : busy ? "working" : "idle"} size={22} /></span>
      <div className="ask-promi-panel-title">
        <strong>Promi</strong>
        <AnimatePresence initial={false} mode="popLayout">
          {status ? <motion.span key={status} className="ask-promi-panel-status" data-status={interactions.length > 0 ? "waiting" : "working"}
            initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: 0.14 }}>
            {status}
          </motion.span> : null}
        </AnimatePresence>
      </div>
      {host === "shell" ? <Button type="button" variant="ghost" size="icon-sm" aria-label="Open Promi full screen" title="Open full screen"
        onPointerDown={(event) => event.stopPropagation()} onClick={onExpand}><Maximize2 /></Button> : null}
      {host === "shell" ? <PinButton defaultPinned={defaultPinned} /> : null}
      <Button type="button" variant="ghost" size="icon-sm" aria-label="Close Promi" title="Close"
        onPointerDown={(event) => event.stopPropagation()} onClick={onClose}><X /></Button>
    </header> : null}
    <main className="chat ask-promi-panel-chat" data-semantic-id="ask-promi-panel-conversation" data-kind="profile"
      data-status={interactions.length > 0 ? "waiting" : busy ? "running" : "idle"}>
      <ConversationViewReceipt chatId={mainChatId} onError={(_, message) => setNotice(message)}
        enabled={Boolean(state && metadata?.needsAttention)} />
      {error && !state ? <div className="banner"><span>Reconnecting to Promi…</span></div> : null}
      {notice ? <div className="banner">
        <span>{notice}</span>
        <Button type="button" variant="ghost" size="icon-sm" className="banner-dismiss" aria-label="Dismiss" onClick={() => setNotice(undefined)}><X /></Button>
      </div> : null}
      {recovered.text ? <RecoveredDraftBanner text={recovered.text} disabled={!state}
        onAdd={restoreRecoveredDraft} onDiscard={recovered.discard} /> : null}
      <Transcript
        key={`ask-promi-panel:${mainChatId ?? "none"}`}
        sessionId={mainChatId}
        messages={transcript}
        historyMessages={history.items}
        markers={markers}
        streaming={phase === "turn" || submitting}
        phase={phase}
        loading={!state}
        renderMode="simple"
        interactions={interactions}
        operations={operations}
        models={models}
        modelRef={modelRef}
        branchActionsDisabled={!state || busy}
        onRewind={rewind}
        onCopy={copy}
        onReplay={replay}
        onRespond={onRespond}
        hasOlder={history.hasOlder}
        loadingOlder={history.loadingOlder}
        olderLoadFailed={history.olderLoadFailed}
        historyPageCount={history.pageCount}
        onLoadOlder={history.loadOlder}
      />
      <ComposerOverlay>
        {mainChatId && <ComposerChipStrip key={mainChatId}>
          <ExtensionUiPanels sessionId={mainChatId} placement="aboveEditor" />
          <SubscriptionChip sessionId={mainChatId} readOnly={!state?.attached || Boolean(error)} />
        </ComposerChipStrip>}
        <div className="queued-messages pending-conversation-work" data-semantic-id="pending-conversation-work">
          {mainChatId && state ? <PendingWork sessionId={mainChatId} items={state.snapshot.pendingWork} interrupting={busy} /> : null}
        </div>
        <Composer
          key={`ask-promi-panel-composer:${mainChatId ?? "none"}`}
          sessionId={mainChatId}
          chatTitle="Promi"
          disabledReason={disabledReason}
          streaming={busy}
          interruptible={operations.length > 0}
          phase={phase}
          commands={commands}
          extensionGeneration={extensionGeneration}
          contextUsage={contextUsage}
          notices={notices}
          costHistory={costHistory}
          draft={draft}
          onDraftApplied={draftApplied}
          onSend={send}
          onStop={stop}
          getChatSession={() => remoteRef.current}
        />
        <ExtensionUiPanels sessionId={mainChatId} placement="belowEditor" />
      </ComposerOverlay>
    </main>
  </div></WorkExpansionProvider></ReadAloudProvider>;
}

function PinButton({ defaultPinned }: { defaultPinned?: boolean }) {
  const pinned = useAskPromiPinned(defaultPinned);
  return <Button type="button" variant="ghost" size="icon-sm" aria-pressed={pinned}
    aria-label={pinned ? "Unpin Promi" : "Pin Promi beside the page"} title={pinned ? "Unpin" : "Pin beside the page"}
    onPointerDown={(event) => event.stopPropagation()} onClick={() => setPinned(!pinned)}>
    {pinned ? <PinOff /> : <Pin />}
  </Button>;
}
