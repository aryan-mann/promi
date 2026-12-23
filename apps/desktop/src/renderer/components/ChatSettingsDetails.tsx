import type { ReactNode } from "react";
import type { SessionContextUsage, TransientNotice } from "@promi/protocol";
import type { ConversationTurnCost } from "../conversation-costs.js";
import { ContextUsage, CostHistory, costSummaryLabel } from "./Composer.js";

/** Supply ModelSelector variant="fields" as model; selection remains owned by the chat. */
export function ChatSettingsDetails({ model, contextUsage, costHistory, notices = [] }: {
  model?: ReactNode;
  contextUsage?: SessionContextUsage;
  costHistory: readonly ConversationTurnCost[];
  notices?: readonly TransientNotice[];
}) {
  const costLabel = costSummaryLabel(notices, costHistory);
  return <>
    {model ? <div className="mobile-chat-model-fields" data-testid="chat-settings-model" data-semantic-id="chat-settings-model">{model}</div> : null}
    <div className="mobile-chat-usage" data-testid="chat-settings-usage" data-semantic-id="chat-settings-usage">
      <div>
        <span className="mobile-chat-usage-label">Conversation cost</span>
        <CostHistory variant="summary" label={costLabel ?? "–"} turns={costHistory} />
      </div>
      <div>
        <span className="mobile-chat-usage-label">Context used</span>
        {contextUsage ? <ContextUsage variant="summary" usage={contextUsage} /> :
          <span className="mobile-chat-usage-value" data-state="unknown" aria-label="Context usage available after the next response">–</span>}
      </div>
    </div>
  </>;
}
