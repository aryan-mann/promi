import type {
  SessionCompactionFailure,
  SessionContextUsage,
  SessionRunFailure,
  TransientNotice,
} from "@promi/protocol";
import {
  AlertTriangle,
  CircleAlert,
  CircleDollarSign,
  Gauge,
  SlidersHorizontal,
  Sparkles,
  Zap,
} from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { type ReactNode, type Ref, useRef, useState } from "react";

import type { ConversationTurnCost } from "../conversation-costs.js";
import { ComposerChip } from "./ComposerChip.js";
import { CostHistoryContent } from "./Composer.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu.js";

const EMPTY_NOTICES: readonly TransientNotice[] = [];
const MAX_STATUS_DETAIL_CHARS = 280;

export interface OptionsStatusChip {
  readonly id: "run-failure" | "compaction-failure" | "cache-miss" | "context";
  readonly tone: "neutral" | "notice" | "warning" | "error";
  readonly label: string;
  readonly detail?: string;
}

function formatUsdShort(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "$0.00";
  if (value < 0.01) return `$${value.toFixed(4)}`;
  return `$${value.toFixed(2)}`;
}

/**
 * Strip internal transport/protocol prefixes and stack frames before showing status detail
 * to a user. Never leak internal implementation names into visible copy.
 */
export function sanitizeStatusDetail(raw?: string): string | undefined {
  if (!raw) return undefined;
  const firstLine = raw
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .find((line) => line.length > 0 && !line.startsWith("at "));
  if (!firstLine) return undefined;
  const cleaned = firstLine
    .replace(/^(?:invalid\/[\w-]+|pi(?:\.[\w-]+)*|chord(?:\.[\w-]+)*|Error):\s*/iu, "")
    .replace(/\bpi\.live\b/giu, "live")
    .trim();
  if (!cleaned) return undefined;
  return cleaned.length > MAX_STATUS_DETAIL_CHARS
    ? `${cleaned.slice(0, MAX_STATUS_DETAIL_CHARS - 1)}…`
    : cleaned;
}

export function formatRunFailureChip(failure: SessionRunFailure): Omit<OptionsStatusChip, "id" | "tone"> {
  const normalized = failure.reason.trim().toLowerCase();
  let label = "Reply failed";
  if (/abort|cancel/u.test(normalized)) label = "Reply stopped";
  else if (/timeout|timed[_ -]?out/u.test(normalized)) label = "Reply timed out";
  else if (/auth|unauthori|credential|key/u.test(normalized)) label = "Sign-in required";
  else if (/rate[_ -]?limit|429|overload|quota/u.test(normalized)) label = "Model busy";
  else if (/network|connect|socket|fetch|offline/u.test(normalized)) label = "Connection interrupted";
  else if (/context|length|overflow/u.test(normalized)) label = "Context limit reached";
  return {
    label,
    detail: sanitizeStatusDetail(failure.detail),
  };
}

export function formatCompactionFailureChip(
  failure: SessionCompactionFailure,
): Omit<OptionsStatusChip, "id" | "tone"> {
  return {
    label: "Compaction failed",
    detail: sanitizeStatusDetail(failure.error),
  };
}

export function formatCacheMissChip(
  notice: TransientNotice,
): Omit<OptionsStatusChip, "id" | "tone"> {
  const suffix = notice.estimatedAdditionalCost > 0
    ? ` · +${formatUsdShort(notice.estimatedAdditionalCost)}`
    : "";
  return {
    label: `Cache miss${suffix}`,
    detail: sanitizeStatusDetail(notice.message),
  };
}

/** Build the ordered top status chips shown inside the Options menu. */
export function buildOptionsStatusChips({
  contextUsage,
  notices,
  runFailure,
  compactionFailure,
}: {
  contextUsage?: SessionContextUsage;
  notices?: readonly TransientNotice[];
  runFailure?: SessionRunFailure;
  compactionFailure?: SessionCompactionFailure;
}): OptionsStatusChip[] {
  const chips: OptionsStatusChip[] = [];
  if (runFailure) {
    chips.push({
      id: "run-failure",
      tone: "error",
      ...formatRunFailureChip(runFailure),
    });
  }
  if (compactionFailure) {
    chips.push({
      id: "compaction-failure",
      tone: "warning",
      ...formatCompactionFailureChip(compactionFailure),
    });
  }
  const cacheMiss = notices?.find((notice) => notice.kind === "cache_miss");
  if (cacheMiss) {
    chips.push({
      id: "cache-miss",
      tone: "notice",
      ...formatCacheMissChip(cacheMiss),
    });
  }
  const percent =
    contextUsage?.percent == null
      ? undefined
      : Math.round(Math.min(100, Math.max(0, contextUsage.percent)));
  if (percent !== undefined) {
    chips.push({
      id: "context",
      tone: percent >= 85 ? "warning" : "neutral",
      label: `${percent}% context`,
      detail: `${percent}% of the conversation context is currently in use.`,
    });
  }
  return chips;
}

function StatusChipIcon({ id }: { id: OptionsStatusChip["id"] }) {
  switch (id) {
    case "run-failure":
      return <CircleAlert aria-hidden="true" />;
    case "compaction-failure":
      return <AlertTriangle aria-hidden="true" />;
    case "cache-miss":
      return <Zap aria-hidden="true" />;
    case "context":
      return <Gauge aria-hidden="true" />;
  }
}

/**
 * The chat's own settings, as one chip above the composer. Hovering opens a short menu with live
 * status chips at the top and clean Model/Cost panels below.
 */
export function ComposerChatChip({
  children,
  modelLabel,
  modelPicker,
  costLabel,
  costHistory,
  contextUsage,
  notices = EMPTY_NOTICES,
  runFailure,
  compactionFailure,
  touch = false,
  disabled = false,
}: {
  children?: ReactNode;
  /** The chat's model and effort, as the chip and the menu name them. */
  modelLabel: string;
  /** The composer's model picker, rendered inline. */
  modelPicker: ReactNode;
  /** The conversation's cost so far; absent before the first reply. */
  costLabel?: string;
  costHistory: readonly ConversationTurnCost[];
  contextUsage?: SessionContextUsage;
  notices?: readonly TransientNotice[];
  runFailure?: SessionRunFailure;
  compactionFailure?: SessionCompactionFailure;
  touch?: boolean;
  disabled?: boolean;
}) {
  // Panels open beside the whole menu, sharing its bottom edge, not beside the row that opened them.
  const menu = useRef<HTMLDivElement>(null);
  const [expandedChipId, setExpandedChipId] = useState<OptionsStatusChip["id"]>();
  const statusChips = buildOptionsStatusChips({
    contextUsage,
    notices,
    runFailure,
    compactionFailure,
  });
  const hasFailure = Boolean(runFailure || compactionFailure);
  const hasNotice = statusChips.some((chip) => chip.id === "cache-miss");
  const indicatorTone = hasFailure ? "error" : hasNotice ? "notice" : undefined;
  const expandedChip = statusChips.find((chip) => chip.id === expandedChipId && chip.detail);
  const ariaParts = [
    `Options: ${modelLabel}`,
    costLabel,
    ...statusChips.map((chip) => chip.label),
  ].filter(Boolean);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        openOnHover={!touch}
        delay={60}
        closeDelay={180}
        disabled={disabled}
        aria-label={ariaParts.join(", ")}
        data-semantic-id="composer-chat-chip"
        data-testid="composer-chat-chip"
        render={
          <ComposerChip
            icon={SlidersHorizontal}
            tone={indicatorTone ? "attention" : "neutral"}
            trailing={
              indicatorTone ? (
                <span
                  className="composer-options-indicator"
                  data-tone={indicatorTone}
                  aria-hidden="true"
                />
              ) : undefined
            }
            disclosure
          >
            Options
          </ComposerChip>
        }
      />
      <DropdownMenuContent side="top" align="end" sideOffset={6} className="composer-chat-popup">
        <MenuSurface ref={menu} from="below" className="composer-chat-menu">
          {statusChips.length > 0 ? (
            <div
              className="composer-chat-status-section"
              data-semantic-id="composer-options-status-chips"
              data-testid="composer-options-status-chips"
            >
              <div className="composer-chat-status-strip">
                {statusChips.map((chip) => {
                  const expandable = Boolean(chip.detail) && chip.id !== "context";
                  const expanded = expandedChip?.id === chip.id;
                  if (expandable) {
                    return (
                      <button
                        key={chip.id}
                        type="button"
                        className="composer-status-chip"
                        data-tone={chip.tone}
                        data-chip-id={chip.id}
                        aria-expanded={expanded}
                        title={chip.detail}
                        onClick={() =>
                          setExpandedChipId((current) => (current === chip.id ? undefined : chip.id))
                        }
                      >
                        <StatusChipIcon id={chip.id} />
                        <span>{chip.label}</span>
                      </button>
                    );
                  }
                  return (
                    <span
                      key={chip.id}
                      className="composer-status-chip"
                      data-tone={chip.tone}
                      data-chip-id={chip.id}
                      title={chip.detail}
                    >
                      <StatusChipIcon id={chip.id} />
                      <span>{chip.label}</span>
                    </span>
                  );
                })}
              </div>
              {expandedChip?.detail ? (
                <p
                  className="composer-status-detail"
                  data-tone={expandedChip.tone}
                  role={expandedChip.tone === "error" ? "alert" : "status"}
                >
                  {expandedChip.detail}
                </p>
              ) : null}
            </div>
          ) : null}
          <DropdownMenuSub>
            <DropdownMenuSubTrigger openOnHover={!touch} delay={40} className="composer-chat-menu-item">
              <Sparkles aria-hidden="true" />
              <span>Model</span>
              <span className="composer-chat-menu-value">{modelLabel}</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent anchor={menu} side={touch ? "top" : "left"} sideOffset={6} align="end" alignOffset={0} className="composer-chat-popup">
              <MenuSurface from="right" className="composer-chat-submenu composer-chat-model">{modelPicker}</MenuSurface>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger openOnHover={!touch} delay={40} className="composer-chat-menu-item">
              <CircleDollarSign aria-hidden="true" />
              <span>Cost</span>
              <span className="composer-chat-menu-value">{costLabel ?? "$0.00"}</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent anchor={menu} side={touch ? "top" : "left"} sideOffset={6} align="end" alignOffset={0} className="composer-chat-popup">
              <MenuSurface from="right" className="composer-chat-submenu cost-history-popover"><CostHistoryContent turns={costHistory} /></MenuSurface>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          {children}
        </MenuSurface>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// Quick enough to open dozens of times a day, with a little give so it feels placed, not popped.
const SURFACE_SPRING = { type: "spring", stiffness: 900, damping: 50, mass: 0.5 } as const;

/**
 * A flat surface that grows out of whatever opened it: up from a chip, leftward from the menu.
 * Every composer chip that opens something on hover uses it, so they all feel the same.
 */
export function MenuSurface({ ref, from, className, children }: { ref?: Ref<HTMLDivElement>; from: "below" | "right"; className: string; children: ReactNode }) {
  const reduceMotion = useReducedMotion() ?? false;
  const offset = from === "below" ? { y: 6, x: 0 } : { x: 6, y: 0 };
  return (
    <motion.div ref={ref} className={className} style={{ transformOrigin: "var(--transform-origin)" }}
      initial={reduceMotion ? false : { opacity: 0, scale: 0.97, ...offset }}
      animate={{ opacity: 1, scale: 1, x: 0, y: 0 }}
      transition={reduceMotion ? { duration: 0 } : { ...SURFACE_SPRING, opacity: { duration: 0.1 } }}>
      {children}
    </motion.div>
  );
}
