import { memo, useMemo, type ReactNode } from "react";

import { simpleTurnBlocks, type SimpleTurnBlock } from "../assistant-work.js";
import { responseIssue } from "../transcript-groups.js";
import {
  AssistantText,
  AssistantTurnMenu,
  assistantTurnCopyText,
  type AssistantTurnProps,
} from "./Message.js";
import { useArrivedLive } from "./TranscriptOpenedAt.js";
import { PromiUi } from "./PromiUi.js";
import { UiToolActivity } from "./UiToolActivity.js";
import { Bubble, BubbleContent } from "./ui/bubble.js";
import { Message as MessageRow, MessageContent } from "./ui/message.js";
import { AgentMark } from "./AgentMark.js";

/** A texting-style assistant turn: the words Promi wrote, without the work behind them. */
export const SimpleAssistantTurn = memo(function SimpleAssistantTurn({
  sessionId,
  items,
  responseState,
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
  const blocks = useMemo(() => simpleTurnBlocks(items, active), [active, items]);
  const issue = responseIssue(items, responseState);
  const lastTimestamp = Math.max(0, ...items.map((item) => item.timestamp));
  if (blocks.length === 0 && !issue) return null;

  return (
    <AssistantTurnMenu
      copyText={assistantTurnCopyText(items)}
      replayMessageId={replayMessageId}
      models={models}
      modelRef={modelRef}
      branchActionsDisabled={branchActionsDisabled}
      onCopy={onCopy}
      onReplay={onReplay}
    >
      <div className="simple-turn" data-semantic-id="simple-assistant-turn">
        {blocks.map((block) => (
          <SimpleBlock
            key={block.id}
            block={block}
            sessionId={sessionId}
            uiInteractions={uiInteractions}
            onRespond={onRespond}
          />
        ))}
        {issue ? (
          <SimpleBubble
            timestamp={lastTimestamp}
            className={issue.kind === "stopped" ? "simple-issue stopped" : "simple-issue"}
            semanticId={issue.kind === "stopped" ? "stopped-response" : "error-response"}
          >
            <div className="markdown"><p>{issue.message}</p></div>
          </SimpleBubble>
        ) : null}
      </div>
    </AssistantTurnMenu>
  );
});

function SimpleBlock({
  block,
  sessionId,
  uiInteractions,
  onRespond,
}: {
  block: SimpleTurnBlock;
} & Pick<AssistantTurnProps, "sessionId" | "uiInteractions" | "onRespond">) {
  if (block.kind === "typing") return <TypingIndicator />;
  if (block.kind === "display") {
    return sessionId ? (
      <SimpleArrival timestamp={block.timestamp} className="simple-attachment">
        <PromiUi node={block.node} sessionId={sessionId} />
      </SimpleArrival>
    ) : null;
  }
  if (block.kind === "ui") {
    return (
      <SimpleArrival timestamp={block.timestamp} className="simple-attachment">
        <UiToolActivity
          entry={block.entry}
          interaction={uiInteractions.find(
            (interaction) => interaction.toolCallId === block.entry.content.toolCallId,
          )}
          onRespond={onRespond}
        />
      </SimpleArrival>
    );
  }
  return (
    <SimpleBubble timestamp={block.timestamp}>
      <AssistantText parts={block.parts} messageId={block.messageId} />
    </SimpleBubble>
  );
}

function SimpleBubble({
  timestamp,
  className,
  semanticId,
  children,
}: {
  timestamp: number;
  className?: string;
  semanticId?: string;
  children: ReactNode;
}) {
  const arrived = useArrivedLive(timestamp);
  return (
    <MessageRow
      className={classNames("message assistant simple-bubble", arrived && "arriving", className)}
      data-semantic-id={semanticId}
    >
      <MessageContent>
        <Bubble variant="muted">
          <BubbleContent className="message-body">{children}</BubbleContent>
        </Bubble>
      </MessageContent>
    </MessageRow>
  );
}

function SimpleArrival({
  timestamp,
  className,
  children,
}: {
  timestamp: number;
  className: string;
  children: ReactNode;
}) {
  const arrived = useArrivedLive(timestamp);
  return <div className={classNames(className, arrived && "arriving")}>{children}</div>;
}

function classNames(...names: readonly (string | false | undefined)[]): string {
  return names.filter(Boolean).join(" ");
}

/** Shown after the user sends, before the first part of the response arrives. */
export function SimplePendingResponse() {
  return (
    <div className="simple-turn">
      <TypingIndicator />
    </div>
  );
}

/** Promi's mark, busy, in the bubble where the reply will appear. */
function TypingIndicator() {
  return (
    <MessageRow className="message assistant simple-bubble simple-typing arriving">
      <MessageContent>
        <Bubble variant="muted">
          <BubbleContent
            className="message-body"
            role="status"
            aria-label="Promi is typing"
            data-semantic-id="typing-indicator"
          >
            <AgentMark state="responding" size={22} />
          </BubbleContent>
        </Bubble>
      </MessageContent>
    </MessageRow>
  );
}
