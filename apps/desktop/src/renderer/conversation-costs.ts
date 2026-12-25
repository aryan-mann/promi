import { messagePreview, type TranscriptItem } from "@promi/protocol";

export interface ConversationTurnCost {
  id: string;
  prompt: string;
  cost: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

interface MutableTurnCost extends ConversationTurnCost {
  usageCount: number;
}

/**
 * Attribute every model/tool usage record to the user message that initiated that stretch of work.
 *
 * Agent turns may contain several assistant messages separated by tools, so summing until the next
 * user message gives a more useful historical number than pricing each protocol item separately.
 */
export function conversationTurnCosts(
  transcript: readonly TranscriptItem[],
): ConversationTurnCost[] {
  const turns: MutableTurnCost[] = [];
  let current: MutableTurnCost | undefined;

  for (const item of transcript) {
    if (item.role === "user") {
      current = emptyTurn(item.id, userPrompt(item));
      turns.push(current);
      continue;
    }

    if (item.role === "notification") continue;
    const usage = item.usage;
    if (!usage) continue;
    if (!current) {
      current = emptyTurn(`opening-${item.id}`, "Opening response");
      turns.push(current);
    }
    current.cost += usage.cost.total;
    current.inputTokens += usage.input;
    current.outputTokens += usage.output;
    current.cacheReadTokens += usage.cacheRead;
    current.cacheWriteTokens += usage.cacheWrite;
    current.usageCount += 1;
  }

  return turns
    .filter((turn) => turn.usageCount > 0)
    .map(({ usageCount: _usageCount, ...turn }) => turn)
    .reverse();
}

export function formatUsd(value: number): string {
  if (value === 0) return "$0.00";
  if (value < 0.0001) return "<$0.0001";
  return `$${value < 0.01 ? value.toFixed(4) : value.toFixed(2)}`;
}

function emptyTurn(id: string, prompt: string): MutableTurnCost {
  return {
    id,
    prompt,
    cost: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    usageCount: 0,
  };
}

// Streaming updates retain unchanged transcript items. Parse their context only once.
const promptLabels = new WeakMap<TranscriptItem, string>();

function userPrompt(item: Extract<TranscriptItem, { role: "user" }>): string {
  const cached = promptLabels.get(item);
  if (cached !== undefined) return cached;
  const text = item.content
    .filter((content) => content.type === "text")
    .map((content) => messagePreview(content.text))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  const label = text || "Message with attachment";
  const prompt = label.length > 72 ? `${label.slice(0, 69)}…` : label;
  promptLabels.set(item, prompt);
  return prompt;
}
