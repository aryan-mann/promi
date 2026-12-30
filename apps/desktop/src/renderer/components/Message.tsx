import type { TranscriptItem } from "@promi/protocol";
import type { AppInteraction, AppInteractionResponse } from "@promi/protocol";
import {
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleMinus,
  Clock3,
  Copy,
  Ellipsis,
  Info,
  LoaderCircle,
  FastForward,
  History,
  MessageCircleQuestionMark,
  MessageSquareText,
  PencilLine,
  Quote,
  RefreshCw,
  Volume2,
  VolumeX,
} from "lucide-react";
import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import {
  collectAssistantRenderBlocks,
  groupAssistantWork,
  latestAssistantToolPreview,
  normalizeWorkToolEntry,
  selectAssistantMessages,
  shownAssistantContent,
  workBlockSpans,
  type AssistantItem,
  type ToolWorkEntry,
  type WorkEntry,
} from "../assistant-work.js";
import { hideDuplicateImageUploads } from "../sent-image-attachments.js";
import { presentQuickMessage } from "../quick-message.js";
import { segmentChatContent } from "../chat-content-segments.js";
import { sentXmlContext } from "./XmlContent.js";
import { SentDetails } from "./SentContext.js";
import {
  responseDurationSeconds,
  responseIssue,
  type AssistantWorkItem,
  type ResponseState,
} from "../transcript-groups.js";
import type { ModelOption } from "../model-options.js";
import {
  formatToolInvocation,
  presentToolActivities,
  type PresentedToolActivity,
} from "../tool-presentation.js";
import { lifecycleIndicator } from "../tool-presentation/app-tools.js";
import { Bubble, BubbleContent } from "./ui/bubble.js";
import { Button } from "./ui/button.js";
import { TranscriptImage } from "./ChatImage.js";
import { LightboxImage } from "./ImageLightbox.js";
import { ChatMarkdown } from "./ChatMarkdown.js";
import { ChatMarkdownSource } from "./ChatMarkdownSource.js";
import { PromiUi } from "./PromiUi.js";
import { CodeHighlighted } from "./CodeHighlighted.js";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "./ui/context-menu.js";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator,
  DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from "./ui/dropdown-menu.js";
import {
  Message as MessageRow,
  MessageContent,
} from "./ui/message.js";
import { Reasoning } from "./Reasoning.js";
import {
  toolActivityKeepsWorkOpen,
  toolActivityRendererFor,
  toolActivityRendersSeparately,
} from "./tool-activity-renderers.js";
import { useOptionalCanvas } from "../canvas/actions.js";
import { ToolResult } from "./ToolResult.js";
import { ToolStatusIcon } from "./ToolStatusIcon.js";
import { useWorkDisclosure } from "./WorkExpansion.js";
import { formatDuration } from "./WorkingDuration.js";
import { useReadAloud } from "../voice/read-aloud.js";
import { AgentMark } from "./AgentMark.js";

const lifecycleIcons = { working: LoaderCircle, pending: Clock3, stopped: CircleMinus, error: CircleAlert, success: CircleCheck, notice: Info };

function LifecycleLabel({ state, children }: { state: keyof typeof lifecycleIcons; children: string }) {
  const Icon = lifecycleIcons[state];
  return <span className="lifecycle-label" data-state={state} data-semantic-id="lifecycle-activity">
    <Icon aria-hidden="true" className={state === "working" ? "spin" : undefined} />
    {children}
  </span>;
}

function ToolDetail({
  activity,
  longDescription,
}: PresentedToolActivity) {
  const [open, setOpen] = useWorkDisclosure(false);
  const canvas = useOptionalCanvas();
  const links = canvas?.toolLinks?.filter((link) => link.tool === activity.toolName) ?? [];
  const lifecycle = lifecycleIndicator(activity);
  return (
    <div className="tool-detail">
      <Button unstyled
        type="button"
        className="tool-detail-head"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
      >
        <ChevronRight
          className={open ? "tool-caret open" : "tool-caret"}
          aria-hidden="true"
        />
        {lifecycle ? <LifecycleLabel state={lifecycle}>{longDescription}</LifecycleLabel> : <>
          <span>{longDescription}</span>
          <ToolStatusIcon status={activity.status} />
        </>}
      </Button>
      {canvas && links.length > 0 ? (
        <div className="tool-links">
          {links.map((link) => (
            <Button
              key={`${link.request.kind}:${link.label}`}
              type="button"
              variant="outline"
              size="xs"
              onClick={() => canvas.open(link.request)}
            >
              {link.label}
            </Button>
          ))}
        </div>
      ) : null}
      {open ? (
        <div className="tool-detail-body">
          <span className="tool-label">Arguments</span>
          <CodeHighlighted
            code={formatToolInvocation(activity.toolName, activity.input)}
            language="javascript"
          />
          {activity.result ? <ToolResult result={activity.result} /> : null}
        </div>
      ) : null}
    </div>
  );
}

function RegisteredToolDetail({
  entry,
  presented,
  interactions,
  onRespond,
}: {
  entry: ToolWorkEntry;
  presented: PresentedToolActivity;
  interactions: readonly Extract<AppInteraction, { kind: "ui" }>[];
  onRespond(response: AppInteractionResponse): Promise<void>;
}) {
  const registration = toolActivityRendererFor(entry);
  if (!registration) return <ToolDetail {...presented} />;
  const RegisteredToolActivity = registration.component;
  return (
    <RegisteredToolActivity
      entry={entry}
      interactions={interactions}
      onRespond={onRespond}
    />
  );
}

interface ToolActivityProps {
  entries: readonly ToolWorkEntry[];
  interactions: readonly Extract<AppInteraction, { kind: "ui" }>[];
  onRespond(response: AppInteractionResponse): Promise<void>;
}

interface AssistantTextProps {
  parts: readonly Extract<AssistantItem["content"][number], { type: "text" }>[];
  messageId: string;
}

interface WorkProps {
  entries: readonly WorkEntry[];
  active: boolean;
  preview?: ToolWorkEntry | undefined;
  startedAt: number;
  endedAt: number;
  uiInteractions: readonly Extract<AppInteraction, { kind: "ui" }>[];
  onRespond(response: AppInteractionResponse): Promise<void>;
}

function sameWorkEntry(left: WorkEntry, right: WorkEntry): boolean {
  if (left === right) return true;
  if (left.kind !== right.kind || left.id !== right.id) return false;
  if (left.kind === "reasoning" && right.kind === "reasoning") {
    return left.text === right.text;
  }
  if (left.kind === "tool" && right.kind === "tool") {
    return (
      left.status === right.status &&
      left.content === right.content &&
      left.result === right.result
    );
  }
  return false;
}

function sameUiInteractions(
  left: readonly Extract<AppInteraction, { kind: "ui" }>[],
  right: readonly Extract<AppInteraction, { kind: "ui" }>[],
): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function sameToolActivityProps(prev: ToolActivityProps, next: ToolActivityProps): boolean {
  if (
    prev.onRespond !== next.onRespond ||
    prev.entries.length !== next.entries.length ||
    !sameUiInteractions(prev.interactions, next.interactions)
  ) {
    return false;
  }
  for (let index = 0; index < prev.entries.length; index += 1) {
    const left = prev.entries[index];
    const right = next.entries[index];
    if (!left || !right || !sameWorkEntry(left, right)) return false;
  }
  return true;
}

export function sameAssistantTextProps(prev: AssistantTextProps, next: AssistantTextProps): boolean {
  if (
    prev.messageId !== next.messageId ||
    prev.parts.length !== next.parts.length
  ) {
    return false;
  }
  for (let index = 0; index < prev.parts.length; index += 1) {
    const left = prev.parts[index];
    const right = next.parts[index];
    if (left !== right && left?.text !== right?.text) return false;
  }
  return true;
}

export function sameWorkProps(prev: WorkProps, next: WorkProps): boolean {
  if (
    prev.active !== next.active ||
    prev.startedAt !== next.startedAt ||
    (!prev.active && prev.endedAt !== next.endedAt) ||
    prev.onRespond !== next.onRespond ||
    prev.entries.length !== next.entries.length ||
    !sameUiInteractions(prev.uiInteractions, next.uiInteractions)
  ) {
    return false;
  }
  if (prev.preview !== next.preview) {
    if (!prev.preview || !next.preview || !sameWorkEntry(prev.preview, next.preview)) return false;
  }
  for (let index = 0; index < prev.entries.length; index += 1) {
    const left = prev.entries[index];
    const right = next.entries[index];
    if (!left || !right || !sameWorkEntry(left, right)) return false;
  }
  return true;
}

const ToolActivity = memo(function ToolActivity({
  entries,
  interactions,
  onRespond,
}: ToolActivityProps) {
  const [open, setOpen] = useWorkDisclosure(false);
  const presentation = useMemo(
    () => presentToolActivities(entries.map(normalizeWorkToolEntry)),
    [entries],
  );
  const singleActivity = presentation.activities.length === 1
    ? presentation.activities[0]
    : undefined;
  const singleEntry = entries.length === 1 ? entries[0] : undefined;
  if (singleActivity && singleEntry) {
    return (
      <RegisteredToolDetail
        entry={singleEntry}
        presented={singleActivity}
        interactions={interactions}
        onRespond={onRespond}
      />
    );
  }

  return (
    <div className={`tool tool-${presentation.status}`}>
      <Button unstyled type="button" className="tool-head" onClick={() => setOpen((value) => !value)} aria-expanded={open}>
        <ChevronRight className={open ? "tool-caret open" : "tool-caret"} aria-hidden="true" />
        <span className="tool-name">{presentation.summary}</span>
        <ToolStatusIcon status={presentation.status} />
      </Button>
      {open ? (
        <div className="tool-body">
          {presentation.activities.map((presented, index) => {
            const entry = entries[index];
            return entry ? (
              <RegisteredToolDetail
                key={presented.activity.id}
                entry={entry}
                presented={presented}
                interactions={interactions}
                onRespond={onRespond}
              />
            ) : null;
          })}
        </div>
      ) : null}
    </div>
  );
}, sameToolActivityProps);

export const AssistantText = memo(function AssistantText({
  parts, messageId,
}: AssistantTextProps) {
  if (parts.length === 0) return null;
  return (
    <div className="turn" data-semantic-id="assistant-text" data-pick-message={messageId}>
      {parts.map((part, index) => (
        <div className="markdown" key={index}>
          <ChatMarkdownSource>{part.text}</ChatMarkdownSource>
        </div>
      ))}
    </div>
  );
}, sameAssistantTextProps);

/** Leaf elapsed timer so active work updates once a second without re-rendering tool/reasoning rows. */
const WorkDurationLabel = memo(function WorkDurationLabel({
  active,
  startedAt,
  endedAt,
}: {
  active: boolean;
  startedAt: number;
  endedAt: number;
}) {
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [active]);

  const seconds = responseDurationSeconds(startedAt, active ? now : endedAt);
  return <span>{`${active ? "Working" : "Worked"} for ${formatDuration(seconds)}`}</span>;
});

/** A summary only: inline forms stay mounted once in the full activity history. */
function LatestToolPreview({ entry, onExpand }: { entry: ToolWorkEntry; onExpand(): void }) {
  const activity = normalizeWorkToolEntry(entry);
  const presentation = presentToolActivities([activity]);
  const lifecycle = lifecycleIndicator(activity);
  const description = presentation.activities.length === 1
    ? presentation.activities[0]?.longDescription ?? presentation.summary
    : presentation.summary;
  return (
    <div className="work-latest" data-semantic-id="latest-tool-preview" data-status={presentation.status}>
      <Button unstyled type="button" className="work-latest-head" onClick={onExpand} title="Show all activity" aria-expanded={false}>
        {lifecycle ? <LifecycleLabel state={lifecycle}>{description}</LifecycleLabel> : <>
          {/* Keyed by its text, so each new step blurs in instead of swapping in place. */}
          <span key={description} className="work-latest-text">{description}</span>
          <ToolStatusIcon status={presentation.status} />
        </>}
      </Button>
    </div>
  );
}

const Work = memo(function Work({
  entries,
  active,
  preview,
  startedAt,
  endedAt,
  uiInteractions,
  onRespond,
}: WorkProps) {
  // Switching to a running chat shouldn't open its tool list. Keep only a live
  // embedded interaction visible by default so its response isn't hidden.
  const needsInlineResponse = entries.some((entry) => entry.kind === "tool" &&
    toolActivityKeepsWorkOpen(entry) &&
    uiInteractions.some((item) => item.toolCallId === entry.content.toolCallId));
  const [open, setOpen] = useWorkDisclosure(needsInlineResponse);
  // Preserve mounted inline HTML/form state once shown; avoid mounting non-interactive collapsed details.
  const [hasOpened, setHasOpened] = useState(open);
  if (open && !hasOpened) setHasOpened(true);
  const preserveCollapsedUi = entries.some(
    (entry) => entry.kind === "tool" && toolActivityRendersSeparately(entry),
  );
  const renderDetails = open || (hasOpened && preserveCollapsedUi);
  const blocks = useMemo(
    () => renderDetails ? groupAssistantWork(entries, toolActivityRendersSeparately) : [],
    [entries, renderDetails],
  );
  return (
    <div className={open ? "work open" : "work"} data-semantic-id="assistant-work">
      <Button unstyled
        type="button"
        className="work-summary"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
      >
        {active ? <AgentMark state="working" size={14} /> : null}
        <WorkDurationLabel active={active} startedAt={startedAt} endedAt={endedAt} />
        <span className="work-caret" aria-hidden="true">
          <ChevronDown />
        </span>
      </Button>
      {!open && preview ? <LatestToolPreview entry={preview} onExpand={() => setOpen(true)} /> : null}
      <div className="work-details" inert={!open} aria-hidden={!open}>
        <div className="work-details-inner">
          {renderDetails ? blocks.map((block) => {
            if (block.kind === "reasoning") {
              return open ? <Reasoning key={block.id} text={block.text} /> : null;
            }
            const entry = block.entries.length === 1 ? block.entries[0] : undefined;
            const registration = entry ? toolActivityRendererFor(entry) : undefined;
            if (!entry || !registration?.renderSeparately) {
              return open ? (
                <ToolActivity
                  key={block.id}
                  entries={block.entries}
                  interactions={uiInteractions}
                  onRespond={onRespond}
                />
              ) : null;
            }
            const RegisteredToolActivity = registration.component;
            return (
              <RegisteredToolActivity
                key={block.id}
                entry={entry}
                interactions={uiInteractions}
                onRespond={onRespond}
              />
            );
          }) : null}
        </div>
      </div>
    </div>
  );
}, sameWorkProps);

/** Props shared by every render mode's assistant turn. */
export interface AssistantTurnProps {
  sessionId?: string;
  items: readonly AssistantWorkItem[];
  responseState: ResponseState;
  startedAt: number;
  replayMessageId?: string;
  models: readonly ModelOption[];
  modelRef?: string;
  branchActionsDisabled: boolean;
  onCopy(text: string): void;
  onReplay(messageId: string, modelRef: string): void;
  uiInteractions: readonly Extract<AppInteraction, { kind: "ui" }>[];
  onRespond(response: AppInteractionResponse): Promise<void>;
}

/** Plain text the user can copy from one assistant turn. */
export function assistantTurnCopyText(items: readonly AssistantWorkItem[]): string {
  const assistants = items.filter((item): item is AssistantItem => item.role === "assistant");
  return selectAssistantMessages(assistants)
    .flatMap((message) => shownAssistantContent(message))
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n\n");
}

function hasAssistantTurnCopyText(items: readonly AssistantWorkItem[]): boolean {
  let textParts = 0;
  for (const item of items) {
    if (item.role !== "assistant") continue;
    for (const part of item.content) {
      if (part.type !== "text") continue;
      if (part.text.length > 0) return true;
      textParts += 1;
      if (textParts > 1) return true;
    }
  }
  return false;
}

/** One complete assistant response, including every reasoning/tool continuation. */
export const AssistantGroup = memo(function AssistantGroup({
  sessionId,
  items,
  responseState,
  startedAt,
  replayMessageId,
  models,
  modelRef,
  branchActionsDisabled,
  onCopy,
  onReplay,
  uiInteractions,
  onRespond,
}: AssistantTurnProps) {
  const active = responseState === "active";
  const assistants = items.filter((item): item is AssistantItem => item.role === "assistant");
  const shown = selectAssistantMessages(assistants);
  const renderBlocks = useMemo(() => collectAssistantRenderBlocks(items), [items]);
  const getCopyText = useCallback(() => assistantTurnCopyText(items), [items]);
  const showWork = renderBlocks.some((block) => block.kind === "work");
  const latestToolPreview = latestAssistantToolPreview(renderBlocks, active);
  const lastWorkIndex = renderBlocks.reduce(
    (last, block, index) => block.kind === "work" ? index : block.kind === "display" ? -1 : last,
    -1,
  );
  const issue = responseIssue(items, responseState);
  if (shown.length === 0 && !showWork && !issue && !active) return null;
  const endedAt = Math.max(startedAt, ...items.map((item) => item.timestamp));
  const spans = workBlockSpans(renderBlocks, items, startedAt, endedAt);

  return (
    <AssistantTurnMenu
      hasCopyText={hasAssistantTurnCopyText(items)}
      getCopyText={getCopyText}
      replayMessageId={replayMessageId}
      models={models}
      modelRef={modelRef}
      branchActionsDisabled={branchActionsDisabled}
      onCopy={onCopy}
      onReplay={onReplay}
    >
        <MessageRow className={active ? "message assistant streaming" : "message assistant"}>
          <MessageContent>
            <Bubble variant="ghost">
              <BubbleContent className="message-body">
                {renderBlocks.map((block, index) =>
                  block.kind === "text" ? (
                    <AssistantText key={block.id} parts={block.parts} messageId={block.messageId} />
                  ) : block.kind === "display" ? (
                    sessionId && <PromiUi key={block.id} node={block.node} sessionId={sessionId} />
                  ) : (
                    <Work
                      key={block.id}
                      entries={block.entries}
                      preview={index === lastWorkIndex ? latestToolPreview : undefined}
                      active={active && index === lastWorkIndex}
                      startedAt={spans.get(block.id)?.startedAt ?? startedAt}
                      endedAt={spans.get(block.id)?.endedAt ?? endedAt}
                      uiInteractions={uiInteractions}
                      onRespond={onRespond}
                    />
                  ),
                )}
                {issue ? (
                  <div
                    className="turn"
                    data-semantic-id={issue.kind === "stopped" ? "stopped-response" : "error-response"}
                  >
                    <div className="markdown"><p>{issue.message}</p></div>
                  </div>
                ) : null}
                {active &&
                !renderBlocks.some((block) => block.kind !== "work") ? (
                  <span className="caret" />
                ) : null}
              </BubbleContent>
            </Bubble>
          </MessageContent>
        </MessageRow>
    </AssistantTurnMenu>
  );
});

// Read only this turn's rendered Markdown, on demand. A fenced `> example`
// is not a quote, and continuation lines belong to the same blockquote.
function replyQuotes(turn: HTMLElement) {
  const quotes: string[] = [];
  if (turn.closest('[data-voice-hide-text="true"]')) return quotes;
  for (const block of turn.querySelectorAll('[data-semantic-id="assistant-text"] > .markdown blockquote')) {
    if (block.parentElement?.closest("blockquote")) continue;
    const copy = block.cloneNode(true);
    if (!(copy instanceof Element)) continue;
    for (const control of copy.querySelectorAll("[data-pick-ui], [hidden], [aria-hidden=true]")) control.remove();
    // Markdown inserts a single newline between elements, even for separate paragraphs.
    for (const paragraph of copy.querySelectorAll("p + p")) paragraph.before("\n");
    const text = copy.textContent.trim();
    if (text) quotes.push(text);
  }
  return quotes;
}

const quoteCharacters = new Intl.Segmenter(undefined, { granularity: "grapheme" });
function quotePreview(text: string) {
  let label = "";
  let count = 0;
  for (const { segment } of quoteCharacters.segment(text.replace(/\s+/gu, " "))) {
    if (count++ === 10) return label.trimEnd() + "…";
    label += segment;
  }
  return label;
}

function QuoteActions({ quotes, onCopy }: { quotes: readonly string[]; onCopy(text: string): void }) {
  if (!quotes.length) return null;
  const grouped = quotes.length > 2;
  const items = quotes.map((text, index) => (
    <DropdownMenuItem key={index} onClick={() => onCopy(text)} title={text}>
      {!grouped && <Quote aria-hidden="true" />}
      <span dir="auto">{grouped ? quotePreview(text) : `Copy “${quotePreview(text)}”`}</span>
    </DropdownMenuItem>
  ));
  if (!grouped) return items;
  return <DropdownMenuSub>
    <DropdownMenuSubTrigger><Quote aria-hidden="true" />Copy Quote</DropdownMenuSubTrigger>
    <DropdownMenuSubContent className="w-max min-w-36 max-w-[calc(100vw-24px)]">{items}</DropdownMenuSubContent>
  </DropdownMenuSub>;
}

/** One menu for the entire assistant response in either transcript layout. */
export function AssistantTurnMenu({
  copyText,
  hasCopyText,
  getCopyText,
  replayMessageId,
  models,
  modelRef,
  branchActionsDisabled,
  onCopy,
  onReplay,
  children,
}: Pick<
  AssistantTurnProps,
  "replayMessageId" | "models" | "modelRef" | "branchActionsDisabled" | "onCopy" | "onReplay"
> & {
  children: ReactNode;
} & (
  | { copyText: string; hasCopyText?: undefined; getCopyText?: undefined }
  | { copyText?: undefined; hasCopyText: boolean; getCopyText(): string }
)) {
  const readAloud = useReadAloud();
  const replayModels = useMemo(
    () => models.filter((model) => model.authenticated && `${model.provider}/${model.id}` !== modelRef),
    [models, modelRef],
  );
  const turn = useRef<HTMLDivElement>(null);
  const [quotes, setQuotes] = useState<string[]>([]);
  const canCopy = copyText !== undefined ? copyText.length > 0 : hasCopyText;
  const resolveCopyText = () => (copyText !== undefined ? copyText : getCopyText());
  const canReplay = replayMessageId && replayModels.length > 0;
  return (
    <div className="assistant-turn" data-semantic-id="assistant-turn" ref={turn}>
      {children}
      {(canCopy || canReplay) && <DropdownMenu onOpenChange={open => {
        if (open && turn.current) setQuotes(replyQuotes(turn.current));
      }}>
        <DropdownMenuTrigger render={<Button type="button" unstyled />} className="reply-actions-trigger"
          data-semantic-id="reply-actions" aria-label="Reply actions" data-pick-ui="reply-actions">
          <Ellipsis aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-max min-w-44 max-w-[calc(100vw-24px)]" aria-label="Reply actions">
          <DropdownMenuItem disabled={!canCopy} onClick={() => onCopy(resolveCopyText())}>
            <Copy />Copy
          </DropdownMenuItem>
          {readAloud && (readAloud.speaking ? (
            <DropdownMenuItem onClick={() => readAloud.stop()}><VolumeX />Stop speaking</DropdownMenuItem>
          ) : (
            <DropdownMenuItem disabled={!canCopy} onClick={() => readAloud.speak(resolveCopyText())}>
              <Volume2 />Say out loud
            </DropdownMenuItem>
          ))}
          <QuoteActions quotes={quotes} onCopy={onCopy} />
          {canReplay && <>
            <DropdownMenuSeparator />
            <DropdownMenuSub>
              <DropdownMenuSubTrigger disabled={branchActionsDisabled}>
                <RefreshCw />Replay with another model
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                {replayModels.map(model => {
                  const ref = `${model.provider}/${model.id}`;
                  return <DropdownMenuItem key={ref} onClick={() => onReplay(replayMessageId, ref)}>{model.name}</DropdownMenuItem>;
                })}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          </>}
        </DropdownMenuContent>
      </DropdownMenu>}
    </div>
  );
}

function quickMessageIcon(kind: string | undefined) {
  if (kind === "wrap-up") return FastForward;
  if (kind === "catch-up") return History;
  if (kind === "umm") return MessageCircleQuestionMark;
  return MessageSquareText;
}

export const Message = memo(function Message({
  message,
  branchActionsDisabled,
  onRewind,
}: {
  message: TranscriptItem;
  branchActionsDisabled: boolean;
  onRewind(messageId: string): void;
}) {
  if (message.role !== "user") return null;
  const images = message.content.filter(content => content.type === "image" || content.type === "storedImage");
  const claimedImages = new Set<number>();
  const chips: ReactNode[] = [];
  const body: ReactNode[] = [];
  let xmlOnly = images.length === 0;
  for (const part of message.content) {
    if (part.type !== "text") continue;
    const text = hideDuplicateImageUploads(part.text, images, claimedImages);
    // Keep unrelated Markdown together; only detach recognized, valid context.
    let prose = "";
    function flush() {
      if (prose.trim()) body.push(<div className="markdown" key={body.length}><ChatMarkdown>{prose}</ChatMarkdown></div>);
      prose = "";
    }
    for (const segment of segmentChatContent(text)) {
      if (segment.kind === "markdown") {
        if (segment.source.trim()) xmlOnly = false;
        prose += segment.source;
        continue;
      }
      const block = segment.block;
      const quick = block.tagName === "quick-message" ? presentQuickMessage(block.raw) : undefined;
      const context = quick ? {
        chip: <SentDetails icon={quickMessageIcon(quick.kind)} label={quick.label}><pre>{block.body}</pre></SentDetails>,
        note: quick.note,
      } : sentXmlContext(block);
      if (!context) { prose += block.raw; continue; }
      chips.push(<Fragment key={chips.length}>{context.chip}</Fragment>);
      if (context.note) {
        flush();
        xmlOnly = false;
        body.push(<span key={body.length} className="sent-context-note" dir="auto">{context.note}</span>);
      }
    }
    flush();
  }
  return (
    <ContextMenu>
      <ContextMenuTrigger className="message-context-trigger">
        <MessageRow align="end" className={xmlOnly && body.length ? "message user xml-only" : "message user"}>
          <MessageContent>
            {chips.length > 0 && <div className="sent-context" data-semantic-id="sent-context">{chips}</div>}
            {(body.length > 0 || images.length > 0) && <Bubble variant="tinted" align="end">
              <BubbleContent className="message-body">
                {images.length ? <div className="message-image-thumbnails" data-semantic-id="sent-image-thumbnails">
                  {images.map((image, index) => image.type === "storedImage"
                    ? <TranscriptImage key={index} messageId={message.id} index={image.index} alt="Uploaded image" />
                    : <LightboxImage key={index} className="message-image"
                      src={`data:${image.mimeType};base64,${image.data}`} alt="Uploaded image" loading="lazy" />)}
                </div> : null}
                {body}
              </BubbleContent>
            </Bubble>}
          </MessageContent>
        </MessageRow>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem disabled={branchActionsDisabled} onClick={() => onRewind(message.id)}>
          <PencilLine />
          Rewind and edit
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
});
