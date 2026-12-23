import {
  effectiveJudgeSettings,
  type JudgeSettings,
  type ToolCallVerdict,
  type ToolPolicyDecision,
  type ToolPolicyRuleOutcome,
} from "@promi/protocol";

import { judgeToolCall, type JudgedToolCall, type SecurityJudge } from "./judge.js";
import {
  describeDenial,
  evaluatePolicies,
  type ResolvedToolPolicy,
  type ToolPolicyStore,
} from "./tool-policies.js";

const RANK: Readonly<Record<ToolCallVerdict, number>> = { allow: 0, ask: 1, deny: 2 };

export interface DecideOptions {
  judge?: SecurityJudge | undefined;
  judgeSettings: JudgeSettings;
  signal?: AbortSignal | undefined;
  now?: () => number;
}

/**
 * Decide one tool call: deny and allow-list rules first, then ask rules, then one judge request
 * for every applicable judge rule. The strictest answer wins.
 */
export async function decideToolCall(
  policies: readonly ResolvedToolPolicy[],
  call: JudgedToolCall,
  options: DecideOptions,
): Promise<ToolPolicyDecision> {
  const now = options.now ?? (() => performance.now());
  const evaluation = evaluatePolicies(policies, call.tool, call.args, call.aliases);
  if (evaluation.denies.length) {
    return finish([...evaluation.denies, ...evaluation.asks], {
      ...(evaluation.judge.length ? { judgeSkipped: true } : {}),
    });
  }
  let judgeMs: number | undefined;
  let judgeSkipped: boolean | undefined;
  const judged: ToolPolicyRuleOutcome[] = [];
  if (evaluation.judge.length) {
    const started = now();
    judged.push(...await judgeToolCall(call, evaluation.judge, options.judgeSettings, options.judge, options.signal));
    if (judged.every((outcome) => outcome.skipped)) judgeSkipped = true;
    else judgeMs = Math.round(now() - started);
  }
  return finish([...evaluation.asks, ...judged], {
    ...(judgeMs === undefined ? {} : { judgeMs }),
    ...(judgeSkipped === undefined ? {} : { judgeSkipped }),
  });
}

function finish(
  outcomes: ToolPolicyRuleOutcome[],
  extra: Pick<ToolPolicyDecision, "judgeMs" | "judgeSkipped">,
): ToolPolicyDecision {
  const triggered = outcomes
    .filter((outcome) => outcome.verdict !== "allow")
    .sort((left, right) => RANK[right.verdict] - RANK[left.verdict]);
  const first = triggered[0];
  const verdict = first?.verdict ?? "allow";
  const reason = verdict === "deny" && first
    ? describeDenial(first)
    : verdict === "ask"
      ? `This call needs the user's confirmation (${describeOutcomes(triggered)}).`
      : outcomes.some((outcome) => outcome.skipped)
        ? "No non-judge policy objects to this call. Judge rules were skipped because the judge is inactive."
        : "No active policy objects to this call.";
  return {
    verdict,
    reason,
    // Keep allowed answers and explicitly skipped outcomes for honest dry-run diagnostics.
    outcomes: [...triggered, ...outcomes.filter((outcome) => outcome.verdict === "allow")],
    ...extra,
  };
}

/** One clause per rule that asked or denied, for dialogs and model-visible reasons. */
export function describeOutcomes(outcomes: readonly ToolPolicyRuleOutcome[]): string {
  return outcomes
    .filter((outcome) => outcome.verdict !== "allow")
    .map((outcome) => `'${outcome.policyName}' rule '${outcome.ruleId}'${outcome.detail ? `: ${outcome.detail}` : ""}`)
    .join("; ");
}

export interface SecurityCheck extends JudgedToolCall {
  /** The chat whose overrides apply; omit for the global set. */
  chatId?: string;
}

/** Store-backed decisions for a chat's effective policies. */
export function decideWithStore(
  store: ToolPolicyStore,
  check: SecurityCheck,
  judge: SecurityJudge | undefined,
  signal?: AbortSignal,
): Promise<ToolPolicyDecision> {
  const state = store.snapshot();
  return decideToolCall(store.effectivePolicies(check.chatId), check, {
    judge,
    judgeSettings: effectiveJudgeSettings(state.judge),
    signal,
  });
}
