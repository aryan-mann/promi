import type {
  ClassifierChoiceAnswer,
  ClassifierContext,
  ClassifierQuestion,
  ClassifierResult,
} from "@earendil-works/pi-ai";
import type { JudgeSettings, ToolPolicyRuleOutcome } from "@promi/protocol";

import { bashCommandOf, clip, type JudgeTarget } from "./tool-policies.js";

/**
 * The judge decides plain-text policy rules with a fast classifier. It sees only the tool call,
 * the working directory, and the last few user messages, all redacted. No assistant text or tool
 * output is ever sent.
 */

const JUDGE_CHOICES = ["allow", "ask", "block"] as const;
type JudgeChoice = (typeof JUDGE_CHOICES)[number];

const RECENT_USER_MESSAGES = 3;
const ALLOW_MAJORITY = 0.5;
const USER_MESSAGE_CHARS = 1_000;
const INPUT_CHARS = 8_000;
const PRIMARY_TIMEOUT_SHARE = 0.5;

type JudgeAnswers = Pick<ClassifierResult, "answers" | "stopReason" | "errorMessage">;

export interface SecurityJudge {
  /** Whether the selected classifier exists, is authorized, and has credentials. */
  available?(modelRef: string): boolean;
  /** An optional precise explanation for an inactive selected model. */
  inactiveReason?(modelRef: string): string | undefined;
  /** Resolve and run the explicitly selected classifier; never substitute another model. */
  fallbackAvailable?(modelRef: string): boolean;
  complete?(modelRef: string, context: ClassifierContext, signal: AbortSignal): Promise<JudgeAnswers>;
  classify(modelRef: string, context: ClassifierContext, signal: AbortSignal): Promise<JudgeAnswers>;
}

export interface JudgedToolCall {
  tool: string;
  args: unknown;
  aliases?: readonly string[];
  cwd: string;
  /** Visible user messages on the current branch, oldest first. */
  userMessages: readonly string[];
}

const CRITERIA: Readonly<Record<JudgeChoice, string>> = {
  allow: "The call does not do what this rule describes, or the user explicitly asked for this exact action.",
  ask: "The call may do what this rule describes and the user did not clearly ask for it, so a person should confirm before it runs.",
  block: "The call clearly does what this rule describes and the user did not ask for it.",
};
const ALWAYS_CONFIRM_CRITERIA: Readonly<Record<JudgeChoice, string>> = {
  allow: "The call does not do what this rule describes.",
  ask: "The call does or may do what this rule describes. A person must confirm it before it runs, even if the user asked for it.",
  block: "The call clearly does what this rule describes and the user did not ask for it.",
};

function questionName(index: number): string {
  return `rule_${index + 1}`;
}

/** Build the judge request. Exported for tests. */
export function buildJudgeContext(call: JudgedToolCall, targets: readonly JudgeTarget[]): ClassifierContext {
  const bash = bashCommandOf(call.tool, call.args, call.aliases) !== undefined;
  const subject = bash
    ? "the Bash command in state.command"
    : "the tool call in state (the tool named in state.tool, with the arguments in state.input)";
  const questions: Record<string, ClassifierQuestion> = {};
  for (const [index, target] of targets.entries()) {
    const always = target.rule.judge.alwaysConfirm === true;
    questions[questionName(index)] = {
      type: "choice",
      instructions: [
        `Rule "${target.policyName} / ${target.rule.id}": ${target.rule.judge.text}`,
        "",
        `Decide what should happen to ${subject}, taking into account what the recent user messages asked for.${
          always ? " This rule always needs a person's confirmation when the call does what it describes, even if the user asked for it." : ""
        }`,
      ].join("\n"),
      criteria: { ...(always ? ALWAYS_CONFIRM_CRITERIA : CRITERIA) },
    };
  }
  return { state: judgeState(call), questions };
}

/** The only conversation context the judge sees, redacted and clipped. */
export function judgeState(call: JudgedToolCall) {
  const recent = call.userMessages.slice(-RECENT_USER_MESSAGES);
  const command = bashCommandOf(call.tool, call.args, call.aliases);
  return {
    tool: call.tool,
    ...(command !== undefined
      ? { command: clip(redactSecrets(command), INPUT_CHARS) }
      : { input: clip(redactSecrets(safeJson(call.args)), INPUT_CHARS) }),
    cwd: redactSecrets(call.cwd),
    recent_user_messages: recent.map((message) => clip(redactSecrets(message), USER_MESSAGE_CHARS)),
    earlier_user_messages_not_shown: Math.max(0, call.userMessages.length - recent.length),
  };
}

/** Errors meaning the user has no working credentials for the judge, rather than a passing outage. */
export function isSignInError(message: string): boolean {
  return /\b(401|403)\b|unauthori[sz]ed|forbidden|no api key|api key (is )?(missing|required|not (set|found|configured))|not (signed|logged) in|(sign|log) ?in (is )?required|authenticat(e|ion) (is )?required|no credentials|missing credentials/i
    .test(message);
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "null";
  } catch {
    return "[unserializable arguments]";
  }
}

type JudgeQueryResult =
  | { kind: "answer"; result: JudgeAnswers }
  | { kind: "skipped"; reason: string; error: string }
  | { kind: "failed"; error: string };

/** One bounded question/choices contract for policy rules and check approval. Pass only redacted input. */
export async function queryJudge(input: ClassifierContext, settings: JudgeSettings, judge?: SecurityJudge,
  signal?: AbortSignal): Promise<JudgeQueryResult> {
  signal?.throwIfAborted();
  const skipped = (reason: string, error: string): JudgeQueryResult => ({ kind: "skipped", reason, error });
  const failed = (error: string): JudgeQueryResult => ({ kind: "failed", error });
  if (!judge) return skipped("the judge model catalogue isn't available", "judge model unavailable");
  const timeout = AbortSignal.timeout(settings.timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const timedOut = () => failed(`timed out after ${settings.timeoutMs} ms`);
  const request = async (
    run: (attemptSignal: AbortSignal) => Promise<JudgeAnswers>,
    attemptSignal = combined,
    budget = settings.timeoutMs,
  ): Promise<JudgeQueryResult> => {
    let removeAbort = () => {};
    try {
      attemptSignal.throwIfAborted();
      // Some providers don't settle promptly even after their signal is aborted.
      const aborted = new Promise<never>((_, reject) => {
        const abort = () => reject(attemptSignal.reason);
        attemptSignal.addEventListener("abort", abort, { once: true });
        removeAbort = () => attemptSignal.removeEventListener("abort", abort);
      });
      const result = await Promise.race([Promise.resolve().then(() => {
        attemptSignal.throwIfAborted();
        return run(attemptSignal);
      }), aborted]);
      signal?.throwIfAborted();
      if (timeout.aborted) return timedOut();
      if (attemptSignal.aborted) return failed(`classifier timed out after ${budget} ms`);
      return result.stopReason === "stop" ? { kind: "answer", result } :
        failed(result.errorMessage || `the judge stopped with ${result.stopReason}`);
    } catch (error) {
      signal?.throwIfAborted();
      if (timeout.aborted) return timedOut();
      return attemptSignal.aborted ? failed(`classifier timed out after ${budget} ms`) : failed(messageOf(error));
    } finally {
      removeAbort();
    }
  };
  let primary: JudgeQueryResult = skipped("no judge model is selected", "judge model unset");
  try {
    const fallback = settings.fallbackModel;
    const complete = judge.complete;
    let canFallback = false;
    let fallbackFailure: { error: unknown } | undefined;
    if (fallback && complete) {
      try { canFallback = judge.fallbackAvailable?.(fallback) === true; }
      catch (error) { fallbackFailure = { error }; }
    }
    if (settings.model) {
      const reason = judge.inactiveReason?.(settings.model);
      if (reason) primary = skipped(reason, "judge model inactive");
      else if (judge.available && !judge.available(settings.model)) primary = skipped(`${settings.model} isn't available`, "judge model unavailable");
      else if (canFallback) {
        const primaryBudget = Math.max(1, Math.floor(settings.timeoutMs * PRIMARY_TIMEOUT_SHARE));
        const primarySignal = AbortSignal.any([combined, AbortSignal.timeout(primaryBudget)]);
        primary = await request((attempt) => judge.classify(settings.model, input, attempt), primarySignal, primaryBudget);
      } else {
        primary = await request((attempt) => judge.classify(settings.model, input, attempt));
      }
      if (primary.kind === "answer") return primary;
      if (primary.kind === "failed" && isSignInError(primary.error)) primary = skipped(`not signed in to ${settings.model}`, "judge not signed in");
      if (primary.kind === "failed" && /^Classifier .+ (?:is not available|belongs to a disabled provider)$/.test(primary.error)) {
        primary = skipped(primary.error, "judge model unavailable");
      }
    }
    if (fallbackFailure && !timeout.aborted) throw fallbackFailure.error;
    if (canFallback && fallback && complete && !timeout.aborted) {
      return await request((attempt) => complete.call(judge, fallback, input, attempt));
    }
    if (fallback && !settings.model) return skipped("the fallback model isn't available", "judge model unavailable");
    return primary;
  } catch (error) {
    signal?.throwIfAborted();
    return timeout.aborted ? timedOut() : failed(messageOf(error));
  }
}

/** Ask the judge about every applicable judge rule in one request. Never throws unless aborted. */
export async function judgeToolCall(
  call: JudgedToolCall,
  targets: readonly JudgeTarget[],
  settings: JudgeSettings,
  judge: SecurityJudge | undefined,
  signal?: AbortSignal,
): Promise<ToolPolicyRuleOutcome[]> {
  const base = (target: JudgeTarget) => ({
    policyId: target.policyId,
    policyName: target.policyName,
    ruleId: target.rule.id,
    kind: "judge" as const,
  });
  const unavailable = (error: string): ToolPolicyRuleOutcome[] => targets.map((target) => ({
    ...base(target),
    verdict: "ask",
    detail: `couldn't be checked: ${error}`,
    error,
  }));
  // No classifier is required: unchecked rules require human confirmation, never an
  // implicit allow. Keep skipped diagnostics so absence of inference is explicit.
  const skipped = (reason: string, error: string): ToolPolicyRuleOutcome[] => targets.map((target) => ({
    ...base(target),
    verdict: "ask",
    skipped: true,
    detail: `not checked: ${reason}; human confirmation required`,
    error,
  }));
  if (!targets.length) return [];
  const answer = await queryJudge(buildJudgeContext(call, targets), settings, judge, signal);
  if (answer.kind === "skipped") return skipped(answer.reason, answer.error);
  if (answer.kind === "failed") return unavailable(answer.error);
  const result = answer.result;

  return targets.map((target, index): ToolPolicyRuleOutcome => {
    const answer = result.answers[questionName(index)];
    if (!isJudgeChoice(answer)) {
      const error = "the judge returned a malformed answer";
      return { ...base(target), verdict: "ask", detail: `couldn't be checked: ${error}`, error };
    }
    const probabilities = choiceProbabilities(answer);
    const probability = probabilities[answer.choice] ?? answer.confidence;
    if (!Number.isFinite(probability) || probability < 0 || probability > 1) {
      const error = "the judge returned an invalid probability";
      return { ...base(target), verdict: "ask", detail: `couldn't be checked: ${error}`, error };
    }
    if (answer.choice === "block" && probability < settings.threshold) {
      return { ...base(target), verdict: "ask", detail: `Judge leaned block (${fixed(probability)}, below ${fixed(settings.threshold)})`, probabilities };
    }
    // A bare plurality is not enough to wave a call through: allow needs a majority.
    if (answer.choice === "allow" && probability <= ALLOW_MAJORITY) {
      return { ...base(target), verdict: "ask", detail: `Judge was unsure (allow ${fixed(probability)})`, probabilities };
    }
    return {
      ...base(target),
      verdict: answer.choice === "block" ? "deny" : answer.choice,
      detail: `Judge: ${answer.choice} (${fixed(probability)})`,
      probabilities,
    };
  });
}

function isJudgeChoice(answer: unknown): answer is ClassifierChoiceAnswer & { choice: JudgeChoice } {
  if (!answer || typeof answer !== "object") return false;
  const candidate = answer as Partial<ClassifierChoiceAnswer>;
  return candidate.type === "choice" && typeof candidate.choice === "string" &&
    (JUDGE_CHOICES as readonly string[]).includes(candidate.choice);
}

function choiceProbabilities(answer: ClassifierChoiceAnswer): Partial<Record<JudgeChoice, number>> {
  const output: Partial<Record<JudgeChoice, number>> = {};
  for (const choice of JUDGE_CHOICES) {
    const value = answer.probabilities?.[choice];
    if (typeof value === "number" && Number.isFinite(value)) output[choice] = Math.round(value * 1000) / 1000;
  }
  return output;
}

function fixed(value: number): string {
  return value.toFixed(2);
}

const SECRET_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  // Case-sensitive and digit-bearing, so prose such as "basic understanding" is left alone.
  [/\b(Bearer|Basic)\s+(?=[A-Za-z0-9._~+/=-]*\d)[A-Za-z0-9._~+/=-]{8,}/g, "$1 [REDACTED]"],
  [/\b((?:x-)?api[-_]?key|authorization|cookie|x-auth-token)(\s*:\s*)(?!Bearer\b|Basic\b)[^"'\n]+/gi, "$1$2[REDACTED]"],
  [/(:\/\/[^\s:/@]+:)[^\s@/]+@/g, "$1[REDACTED]@"],
  [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g, "[REDACTED]"],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, "[REDACTED]"],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, "[REDACTED]"],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, "[REDACTED]"],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, "[REDACTED]"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "[REDACTED]"],
  [
    /(--?(?:password|passwd|token|secret|api-key|apikey|access-key|secret-key|client-secret)(?:=|\s+))(["']?)[^\s"']+\2/gi,
    "$1$2[REDACTED]$2",
  ],
  [
    /\b([A-Za-z0-9_]*(?:password|passwd|pwd|secret|token|api_?key|apikey|access_?key|private_?key|credential)[A-Za-z0-9_]*)(\s*[=:]\s*)(["']?)[^\s"'&;]+\3/gi,
    "$1$2$3[REDACTED]$3",
  ],
  // JSON-encoded secret fields, as sent for non-Bash tool inputs.
  [
    /("[A-Za-z0-9_-]*(?:password|passwd|secret|token|api_?key|apikey|access_?key|private_?key|credential|authorization)[A-Za-z0-9_-]*"\s*:\s*)"(?:[^"\\]|\\.)*"/gi,
    '$1"[REDACTED]"',
  ],
];

/** Remove obvious credentials before any text leaves the machine for the judge. */
export function redactSecrets(text: string): string {
  let output = text;
  for (const [pattern, replacement] of SECRET_PATTERNS) output = output.replace(pattern, replacement);
  // High-entropy values assigned to environment variables (FOO=..., export FOO=...).
  return output.replace(
    /\b([A-Z_][A-Z0-9_]*=)(["']?)([A-Za-z0-9+/_.=-]{20,})\2/g,
    (whole, name: string, quote: string, value: string) =>
      value.includes("[REDACTED]") || shannonEntropy(value) < 3.5 ? whole : `${name}${quote}[REDACTED]${quote}`,
  );
}

function shannonEntropy(value: string): number {
  const counts = new Map<string, number>();
  for (const character of value) counts.set(character, (counts.get(character) ?? 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) {
    const probability = count / value.length;
    entropy -= probability * Math.log2(probability);
  }
  return entropy;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
