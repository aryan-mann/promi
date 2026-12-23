import {
  uiToolInputSchema,
  type TranscriptItem,
  type UiToolInput,
} from "@promi/protocol";

import type { ToolWorkEntry } from "./assistant-work.js";

type UiQuestionsInput = Extract<UiToolInput, { kind: "questions" }>;

export function findUiQuestionsInput(
  items: readonly TranscriptItem[],
  toolCallId: string,
): UiQuestionsInput | undefined {
  for (let itemIndex = items.length - 1; itemIndex >= 0; itemIndex -= 1) {
    const item = items[itemIndex];
    if (item?.role !== "assistant") continue;
    for (let partIndex = item.content.length - 1; partIndex >= 0; partIndex -= 1) {
      const part = item.content[partIndex];
      if (part?.type !== "toolCall" || part.toolCallId !== toolCallId) continue;
      const parsed = uiToolInputSchema.safeParse(part.input);
      return parsed.success && "kind" in parsed.data && parsed.data.kind === "questions"
        ? parsed.data
        : undefined;
    }
  }
  return undefined;
}

export function parseUiResult(entry: ToolWorkEntry): unknown | undefined {
  const text = entry.result?.content.find((part) => part.type === "text");
  if (!text || text.type !== "text") return undefined;
  try {
    return JSON.parse(text.text);
  } catch {
    return undefined;
  }
}

export function hasSubmittedHtmlAnswer(entry: ToolWorkEntry): boolean {
  const result = parseUiResult(entry);
  return Boolean(
    result &&
    typeof result === "object" &&
    "kind" in result &&
    (result.kind === "html" || result.kind === "html_file") &&
    "value" in result,
  );
}

export function secureUiDocument(
  html: string,
  resizeToken: string,
  answerToken?: string,
): string {
  const answerBridge = answerToken
    ? `window.answer=(value)=>parent.postMessage({type:'promi-ui-answer',token:${JSON.stringify(answerToken)},value},'*');`
    : "";
  const bridge = `<script>${answerBridge}const report=()=>parent.postMessage({type:'promi-ui-resize',token:${JSON.stringify(resizeToken)},height:Math.max(document.documentElement.scrollHeight,document.body?.scrollHeight||0)},'*');addEventListener('DOMContentLoaded',()=>{report();new ResizeObserver(report).observe(document.documentElement)});addEventListener('load',report);</script>`;
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src 'none'; worker-src 'none'; frame-src 'none'; child-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'"><meta name="referrer" content="no-referrer">${bridge}${html}`;
}
