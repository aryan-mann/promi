import type { CompactionModelSettings } from "@promi/protocol";
import { AgentDoc, CompactionTask, defineExtension, hook, type HookApi } from "@promi/runtime/native";
import { clampThinkingLevel, getSupportedThinkingLevels, type Api, type AssistantMessage, type Message, type Model, type ModelThinkingLevel } from "@promi/runtime/models";

/** Longest a configured compaction model may take before the chat's own model writes the summary instead. */
export const COMPACTION_MODEL_TIMEOUT_MS = 2 * 60_000;
const TOOL_RESULT_MAX_CHARS = 2_000;
const DEFAULT_RESERVE_TOKENS = 16_384;

const SYSTEM_PROMPT = "You are a context summarization assistant. Read a conversation between a user and an AI assistant and produce a structured summary in the exact format requested.\n\nDo NOT continue the conversation. Do NOT answer questions in it. Output ONLY the structured summary.";
const SUMMARY_PROMPT = `The messages above are a conversation to summarize. Create a structured context checkpoint summary that another LLM will use to continue the work. If the conversation starts with an earlier summary, preserve its information and fold the newer messages into it.

Use this EXACT format:

## Goal
[What is the user trying to accomplish? Can be multiple items if the session covers different tasks.]

## Constraints & Preferences
- [Any constraints, preferences, or requirements mentioned by user]
- [Or "(none)" if none were mentioned]

## Progress
### Done
- [x] [Completed tasks/changes]

### In Progress
- [ ] [Current work]

### Blocked
- [Issues preventing progress, if any]

## Key Decisions
- **[Decision]**: [Brief rationale]

## Next Steps
1. [Ordered list of what should happen next]

## Critical Context
- [Any data, examples, or references needed to continue]
- [Or "(none)" if not applicable]

Keep each section concise. Preserve exact file paths, function names, and error messages.`;

export interface NativeCompactionModelOptions {
  settings(): CompactionModelSettings;
  /** Whether Settings → Models currently allows this model. */
  allowed(provider: string, modelId: string): boolean;
  /** A short, value-free reason the chat's own model wrote the summary instead. */
  warn(message: string): void;
  timeoutMs?: number;
}

/** Plain-text transcript of the summarized messages; thinking is omitted and tool output is truncated. */
export function serializeCompactionSource(messages: readonly Message[]): string {
  const text = (content: string | readonly { type: string; text?: string }[]) => typeof content === "string"
    ? content : content.flatMap(block => block.type === "text" && block.text ? [block.text] : []).join("\n");
  const parts: string[] = [];
  for (const message of messages) {
    if (message.role === "user") { const body = text(message.content); if (body) parts.push(`[User]: ${body}`); }
    else if (message.role === "assistant") {
      const body = text(message.content); if (body) parts.push(`[Assistant]: ${body}`);
      const calls = message.content.flatMap(block => block.type === "toolCall"
        ? [`${block.name}(${Object.entries(block.arguments).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join(", ")})`] : []);
      if (calls.length) parts.push(`[Assistant tool calls]: ${calls.join("; ")}`);
    } else if (message.role === "toolResult") {
      const body = text(message.content);
      if (body) parts.push(`[Tool result]: ${body.length > TOOL_RESULT_MAX_CHARS ? `${body.slice(0, TOOL_RESULT_MAX_CHARS)}\n\n[... ${body.length - TOOL_RESULT_MAX_CHARS} more characters truncated]` : body}`);
    }
  }
  return parts.join("\n\n");
}

function summaryText(message: AssistantMessage): string | undefined {
  if (message.stopReason !== "stop" || message.content.some(block => block.type === "toolCall")) return undefined;
  const text = message.content.flatMap(block => block.type === "text" ? [block.text] : []).join("\n").trim();
  return text || undefined;
}

/**
 * Applies `core.compaction`: summaries come from the configured model and effort. When it is
 * unset, unusable, fails, returns nothing or takes too long, the hook declines to decide and the
 * built-in summarizer uses the chat's own model. Stopping the compaction is never retried.
 */
export function createNativeCompactionModel(options: NativeCompactionModelOptions) {
  const timeoutMs = options.timeoutMs ?? COMPACTION_MODEL_TIMEOUT_MS;
  return defineExtension({ name: "promi.compaction-model", hooks: [hook(CompactionTask, {
    async beforeCompact(compaction, api: HookApi, context) {
      const settings = options.settings();
      if (!settings.model && settings.thinking === "inherit") return undefined;
      const agent = await api.snapshot(AgentDoc, api.conversationId, context);
      const separator = settings.model.indexOf("/");
      const ref = settings.model
        ? { provider: settings.model.slice(0, separator), modelId: settings.model.slice(separator + 1) }
        : agent?.model;
      if (!ref) return undefined;
      const fallback = (reason: string) => { options.warn(`Compaction used the chat's own model: ${reason}.`); return undefined; };
      const model: Model<Api> | undefined = api.models.getModel(ref.provider, ref.modelId);
      if (!model || (settings.model && !options.allowed(ref.provider, ref.modelId))) return fallback(`${settings.model || "the chat's model"} isn't available`);
      const preferred: ModelThinkingLevel = settings.thinking === "inherit" ? agent?.thinkingLevel ?? "off" : settings.thinking;
      const thinking = getSupportedThinkingLevels(model).length ? clampThinkingLevel(model, preferred) : "off";
      const timeout = AbortSignal.timeout(timeoutMs);
      const signal = context.abortSignal ? AbortSignal.any([context.abortSignal, timeout]) : timeout;
      const focus = compaction.instructions ? `\n\nAdditional focus: ${compaction.instructions}` : "";
      const now = Date.now();
      try {
        const message = await api.models.completeSimple(model, { messages: [
          { role: "system", content: SYSTEM_PROMPT, timestamp: now },
          { role: "user", content: [{ type: "text", text: `<conversation>\n${serializeCompactionSource(compaction.messages)}\n</conversation>\n\n${SUMMARY_PROMPT}${focus}` }], timestamp: now },
        ] }, {
          cacheRetention: "none", signal,
          maxTokens: Math.min(Math.floor(0.8 * DEFAULT_RESERVE_TOKENS), model.maxTokens > 0 ? model.maxTokens : Number.POSITIVE_INFINITY),
          ...(thinking === "off" ? {} : { reasoning: thinking }),
        });
        context.abortSignal?.throwIfAborted();
        const summary = summaryText(message);
        if (summary !== undefined) return { summary };
        return fallback(message.stopReason === "aborted" && timeout.aborted ? "the compaction model took too long" : "the compaction model returned no summary");
      } catch {
        context.abortSignal?.throwIfAborted();
        return fallback(timeout.aborted ? "the compaction model took too long" : "the compaction model failed");
      }
    },
  })] });
}
