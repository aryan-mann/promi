import type { SessionContextUsage, TransientNotice } from "@promi/protocol";
import type { CSSProperties } from "react";

import { formatUsd, type ConversationTurnCost } from "../../conversation-costs.js";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover.js";

function formatTokens(tokens: number): string {
  if (tokens < 1_000) return String(tokens);
  if (tokens < 1_000_000) return `${(tokens / 1_000).toFixed(tokens < 10_000 ? 1 : 0)}K`;
  return `${(tokens / 1_000_000).toFixed(1)}M`;
}

export function ContextUsage({ usage, variant = "compact" }: { usage?: SessionContextUsage; variant?: "compact" | "summary" }) {
  if (!usage) return null;
  const percent = usage.percent === null ? undefined : Math.min(100, Math.max(0, usage.percent));
  const used = usage.tokens;
  const remaining = used === null ? undefined : Math.max(0, usage.contextWindow - used);
  const ringStyle = {
    "--context-progress": `${(percent ?? 0) * 3.6}deg`,
  } as CSSProperties;
  const label =
    percent === undefined
      ? "Context usage available after the next response"
      : `Context ${Math.round(percent)}% used`;

  return (
    <Popover>
      <PopoverTrigger
        className={variant === "summary" ? "mobile-chat-usage-value" : percent === undefined ? "context-usage unknown" : "context-usage"}
        style={variant === "compact" ? ringStyle : undefined}
        data-state={percent === undefined ? "unknown" : "available"}
        aria-label={label}
        title={label}
      >
        <span>{percent === undefined ? "–" : `${Math.round(percent)}%`}</span>
      </PopoverTrigger>
      <PopoverContent side="top" align="end" sideOffset={8} className="context-usage-popover">
        <div className="context-usage-head">
          <strong>Context usage</strong>
          <span>
            {percent === undefined ? "Available after next response" : `${Math.round(percent)}% used`}
          </span>
        </div>
        <div className="context-usage-bar" aria-hidden="true">
          <span style={{ width: `${percent ?? 0}%` }} />
        </div>
        <dl>
          <div>
            <dt>Used</dt>
            <dd>{used === null ? "Unknown" : `${formatTokens(used)} tokens`}</dd>
          </div>
          <div>
            <dt>Remaining</dt>
            <dd>{remaining === undefined ? "Unknown" : `${formatTokens(remaining)} tokens`}</dd>
          </div>
          <div>
            <dt>Context window</dt>
            <dd>{formatTokens(usage.contextWindow)} tokens</dd>
          </div>
        </dl>
      </PopoverContent>
    </Popover>
  );
}

export function costSummaryLabel(
  notices: readonly Pick<TransientNotice, "estimatedAdditionalCost">[],
  turns: readonly Pick<ConversationTurnCost, "cost">[],
): string | undefined {
  const notice = notices[0];
  if (notice) return `Cache miss! (${formatUsd(notice.estimatedAdditionalCost)})`;
  if (turns.length === 0) return undefined;
  return formatUsd(turns.reduce((total, turn) => total + turn.cost, 0));
}

export function CostHistory({
  label,
  turns,
  variant = "compact",
}: {
  label: string;
  turns: readonly ConversationTurnCost[];
  variant?: "compact" | "summary";
}) {
  return (
    <Popover>
      <PopoverTrigger
        className={variant === "summary" ? "mobile-chat-usage-value" : "transient-notice"}
        data-state={turns.length === 0 ? "empty" : "available"}
        aria-label={`${label} View conversation cost history`}
        title="View conversation cost history"
      >
        {label}
      </PopoverTrigger>
      <PopoverContent side="top" align="start" sideOffset={8} className="cost-history-popover">
        <CostHistoryContent turns={turns} />
      </PopoverContent>
    </Popover>
  );
}

/** The conversation's cost, turn by turn, as a small table with the total at the bottom. */
export function CostHistoryContent({ turns }: { turns: readonly ConversationTurnCost[] }) {
  const total = turns.reduce((sum, turn) => sum + turn.cost, 0);
  if (turns.length === 0) return <p className="cost-history-empty">Costs appear after a reply finishes.</p>;
  return (
    <table className="cost-table" data-semantic-id="cost-table">
      <thead>
        <tr><th scope="col">Message</th><th scope="col">In</th><th scope="col">Out</th><th scope="col">Cost</th></tr>
      </thead>
      <tbody>
        {turns.map((turn) => (
          <tr key={turn.id}>
            <th scope="row" title={turn.prompt}>{turn.prompt}</th>
            <td>{formatTokens(turn.inputTokens + turn.cacheReadTokens + turn.cacheWriteTokens)}</td>
            <td>{formatTokens(turn.outputTokens)}</td>
            <td>{formatUsd(turn.cost)}</td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr><th scope="row" colSpan={3}>Total</th><td>{formatUsd(total)}</td></tr>
      </tfoot>
    </table>
  );
}
