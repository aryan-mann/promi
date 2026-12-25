import type { TranscriptItem } from "@promi/protocol";
import { describe, expect, it } from "vitest";

import {
  collectAssistantRenderBlocks,
  collectAssistantWork,
  groupAssistantWork,
  latestAssistantToolPreview,
  normalizeWorkToolEntry,
  selectAssistantMessages,
  simpleTurnBlocks,
  workBlockSpans,
} from "./assistant-work.js";
import {
  toolActivityKeepsWorkOpen,
  toolActivityRendererFor,
  toolActivityRendersSeparately,
} from "./components/tool-activity-renderers.js";

describe("assistant work chronology", () => {
  it("keeps tool runs separated by intervening reasoning", () => {
    const entries = collectAssistantWork(items);
    const blocks = groupAssistantWork(entries);

    expect(blocks.map((block) =>
      block.kind === "tools"
        ? `tools:${block.entries.map((entry) => entry.id).join(",")}`
        : `reasoning:${block.text}`,
    )).toEqual([
      "reasoning:First thought",
      "tools:call-1",
      "reasoning:Second thought",
      "tools:call-2,call-3",
      "reasoning:Final thought",
    ]);
  });

  it("times each work block on its own instead of giving every block the whole turn", () => {
    // Work, text, work, text, work: as in a turn with two progress messages before it stopped.
    const items = [
      { ...assistant("m1", [{ type: "thinking" as const, thinking: "Plan" }, toolCall("c1")]), timestamp: 10_000 },
      { ...toolResult("r1", "c1"), timestamp: 40_000 },
      { ...assistant("m2", [{ type: "text" as const, text: "The tint may be hiding it." }, toolCall("c2")]), timestamp: 41_000 },
      { ...toolResult("r2", "c2"), timestamp: 101_000 },
      { ...assistant("m3", [{ type: "text" as const, text: "I found an opaque background." }, toolCall("c3")]), timestamp: 102_000 },
      { ...toolResult("r3", "c3"), timestamp: 107_000 },
    ];
    const blocks = collectAssistantRenderBlocks(items);
    const work = blocks.filter((block) => block.kind === "work");
    expect(work).toHaveLength(3);

    const spans = workBlockSpans(blocks, items, 0, 107_000);
    const seconds = work.map((block) => {
      const span = spans.get(block.id)!;
      return (span.endedAt - span.startedAt) / 1_000;
    });
    // From the turn start to the first text, between the two texts, and from the last text to the end.
    expect(seconds).toEqual([41, 61, 5]);
    expect(new Set(seconds).size).toBe(3);
  });

  it("registers Bash for custom detail rendering without breaking command grouping", () => {
    const entries = collectAssistantWork([
      assistant("assistant-bash", [
        toolCall("bash-one", "bash", { usage: "First", command: "pwd" }),
        toolCall("bash-two", "bash", { usage: "Second", command: "git status" }),
      ]),
    ]);
    const first = entries.find((entry) => entry.kind === "tool");
    if (!first || first.kind !== "tool") throw new Error("Expected a Bash tool entry");

    expect(toolActivityRendererFor(first)).toBeDefined();
    expect(toolActivityRendersSeparately(first)).toBe(false);
    expect(groupAssistantWork(entries, toolActivityRendersSeparately)).toHaveLength(1);
  });

  it("registers MCP scripts for code rendering without breaking grouping", () => {
    const entries = collectAssistantWork([
      assistant("assistant-mcp-script", [
        toolCall("script-one", "mcpScript", { code: "return 1;" }),
        toolCall("script-two", "mcpScript", { code: "return 2;" }),
      ]),
    ]);
    const first = entries.find((entry) => entry.kind === "tool");
    if (!first || first.kind !== "tool") throw new Error("Expected an MCP script entry");

    expect(toolActivityRendererFor(first)).toBeDefined();
    expect(toolActivityRendersSeparately(first)).toBe(false);
    expect(groupAssistantWork(entries, toolActivityRendersSeparately)).toHaveLength(1);
  });

  it("registers codemode scripts for the same highlighted JavaScript rendering", () => {
    const entries = collectAssistantWork([
      assistant("assistant-codemode", [
        toolCall("codemode-one", "codemode", { usage: "Count files", code: "return 1;" }),
      ]),
    ]);
    const first = entries.find((entry) => entry.kind === "tool");
    if (!first || first.kind !== "tool") throw new Error("Expected a codemode entry");

    expect(toolActivityRendererFor(first)?.component)
      .toBe(toolActivityRendererFor(collectAssistantWork([
        assistant("assistant-mcp", [toolCall("mcp-one", "mcpScript", { code: "return 1;" })]),
      ]).find((entry) => entry.kind === "tool")!)?.component);
    expect(toolActivityRendersSeparately(first)).toBe(false);
  });

  it("keeps HTML visible but lets pending question forms live outside work details", () => {
    const entries = collectAssistantWork([
      assistant("assistant-ui", [
        toolCall("call-html", "ui", { kind: "html", html: "<p>Hello</p>" }),
        toolCall("call-questions", "ui", {
          kind: "questions",
          title: "Choose a date",
          questions: [{ id: "date", kind: "text", question: "Which date?" }],
        }),
      ]),
    ]).filter((entry) => entry.kind === "tool");

    expect(entries).toHaveLength(2);
    expect(toolActivityKeepsWorkOpen(entries[0]!)).toBe(true);
    expect(toolActivityKeepsWorkOpen(entries[1]!)).toBe(false);
  });

  it("keeps a tool-discovery-wrapped UI call in its own chronological block", () => {
    const entries = collectAssistantWork([
      assistant("assistant-ui", [
        toolCall("call-before"),
        toolCall("call-ui", "call_tools", {
          tool: { name: "ui" },
          parameters: { kind: "html", html: "<p>Hello</p>" },
        }),
        toolCall("call-after"),
      ]),
    ]);

    expect(groupAssistantWork(entries, toolActivityRendersSeparately).map((block) =>
      block.kind === "tools"
        ? block.entries.map((entry) => normalizeWorkToolEntry(entry).toolName)
        : [],
    )).toEqual([["read"], ["ui"], ["read"]]);
  });
});

describe("assistant content chronology", () => {
  it("keeps visible text between separate work sections", () => {
    const blocks = collectAssistantRenderBlocks([
      assistant("assistant", [
        { type: "thinking", thinking: "First thought" },
        toolCall("call-1"),
        { type: "text", text: "Progress update" },
        { type: "thinking", thinking: "Second thought" },
        toolCall("call-2"),
      ]),
    ]);

    expect(blocks.map((block) =>
      block.kind === "text"
        ? `text:${block.parts.map((part) => part.text).join("|")}`
        : block.kind === "work" ? `work:${block.entries.map((entry) => entry.kind).join(",")}` : block.id,
    )).toEqual([
      "work:reasoning,tool",
      "text:Progress update",
      "work:reasoning,tool",
    ]);
  });

  it("keeps separate assistant text messages around work", () => {
    const blocks = collectAssistantRenderBlocks([
      assistant("before", [{ type: "text", text: "Before" }]),
      assistant("work", [
        { type: "thinking", thinking: "Thought" },
        toolCall("call"),
      ]),
      toolResult("result", "call"),
      assistant("after", [{ type: "text", text: "After" }]),
    ]);

    expect(blocks.map((block) =>
      block.kind === "text"
        ? `text:${block.parts[0]?.text}`
        : block.kind === "work" ? `work:${block.entries.length}` : block.id,
    )).toEqual(["text:Before", "work:2", "text:After"]);
  });
});

describe("direct promi_ui presentation", () => {
  const input = { type: "column", children: [{ type: "jsx", source: "export default () => <p>Hi</p>" }] };
  const call = toolCall("display-1", "promi_ui", input);
  const result = { ...toolResult("result", call.toolCallId), toolName: "promi_ui", input: {},
    details: { presented: true }, content: [{ type: "text" as const, text: '{"presented":true}' }] };

  it("splits work at the call, not the result, and reuses validated inputs across deltas", () => {
    const turn = [assistant("one", [toolCall("a"), call, toolCall("b")]), result];
    const blocks = collectAssistantRenderBlocks(turn);
    expect(blocks.map(block => block.kind)).toEqual(["work", "display", "work"]);
    expect(collectAssistantWork(turn).map(entry => entry.id)).toEqual(["a", "b"]);
    const display = blocks[1];
    if (display?.kind !== "display") throw new Error("Expected the presentation between calls");
    expect(display.node).toEqual(input);
    const next = simpleTurnBlocks([...turn, assistant("two", [{ type: "text", text: "Next" }])], true);
    expect(next.map(block => block.kind)).toEqual(["display", "text"]);
    expect(next[0]?.kind === "display" && next[0].node).toBe(display.node);
    expect(latestAssistantToolPreview(blocks.slice(0, 2), true)).toBeUndefined();
    expect(latestAssistantToolPreview(blocks, true)?.id).toBe("b");
    expect([...workBlockSpans(blocks, turn, 0, 4000).values()]).toEqual([
      { startedAt: 0, endedAt: 2000 }, { startedAt: 2000, endedAt: 4000 },
    ]);
  });

  it("keeps discovery, invalid, delegated, pending, mismatched and failed calls as ordinary work", () => {
    const one = assistant("one", [call]);
    for (const turn of [
      [one],
      [one, { ...result, status: "running" as const, isError: false as const }],
      [one, { ...result, status: "error" as const, isError: true as const }],
      [one, { ...result, toolName: "other" }],
      [one, { ...result, details: undefined }],
      [one, { ...result, details: { presented: false } }],
      [assistant("two", [toolCall(call.toolCallId, "call_tools", { tool: { name: "promi_ui" }, parameters: input })]),
        { ...result, toolName: "call_tools" }],
      [assistant("one", [{ ...call, input: { type: "list" } }]), result],
      [assistant("one", [{ ...call, input: { type: "describe", name: "Chart" } }]), result],
      [assistant("one", [{ ...call, input: { type: "row", children: [] } }]), result],
    ]) {
      expect(collectAssistantRenderBlocks(turn).map(block => block.kind)).toEqual(["work"]);
      expect(simpleTurnBlocks(turn, false)).toEqual([]);
    }
  });

  it("still waits for ask_questions without a duplicate form or typing cue", () => {
    const question = toolCall("question", "ask_questions", {});
    expect(simpleTurnBlocks([assistant("one", [call, question]), result], true).map(block => block.kind))
      .toEqual(["display"]);
  });
});

describe("collapsed latest-tool preview", () => {
  it("shows only the most recent call, retaining its result while the response is active", () => {
    const blocks = collectAssistantRenderBlocks(items);
    const preview = latestAssistantToolPreview(blocks, true);
    expect(preview?.id).toBe("call-3");
    expect(preview?.result?.toolCallId).toBe("call-3");
    expect(latestAssistantToolPreview(blocks, false)).toBeUndefined();
  });

  it("hides the preview when visible response text follows, but not for an empty text delta", () => {
    const work = assistant("work", [toolCall("latest")]);
    expect(latestAssistantToolPreview(collectAssistantRenderBlocks([
      work, assistant("empty", [{ type: "text", text: "  " }]),
    ]), true)?.id).toBe("latest");
    expect(latestAssistantToolPreview(collectAssistantRenderBlocks([
      work, assistant("answer", [{ type: "text", text: "The answer" }]),
    ]), true)).toBeUndefined();
  });

  it("shows subsequent tool work after commentary without reviving older work-only sections", () => {
    const blocks = collectAssistantRenderBlocks([
      assistant("before", [toolCall("old"), { type: "text", text: "Checking another source" }]),
      assistant("after", [toolCall("new"), { type: "thinking", thinking: "Continuing" }]),
    ]);
    expect(latestAssistantToolPreview(blocks, true)?.id).toBe("new");
    expect(latestAssistantToolPreview(collectAssistantRenderBlocks([
      assistant("thinking", [{ type: "thinking", thinking: "Considering the answer" }]),
    ]), true)).toBeUndefined();
  });
});

describe("assistant message presentation", () => {
  it("keeps every visible assistant item and an empty streaming item", () => {
    const streaming = { ...assistant("streaming", []), status: "streaming" as const };
    const messages = [
      assistant("narration", [{ type: "text", text: "I will look that up." }]),
      assistant("empty", [{ type: "thinking", thinking: " " }]),
      assistant("work", [{ type: "thinking", thinking: "Private reasoning" }]),
      streaming,
    ];
    expect(selectAssistantMessages(messages).map((message) => message.id))
      .toEqual(["narration", "work", "streaming"]);
  });
});

describe("simple turn presentation", () => {
  const describeBlocks = (blocks: ReturnType<typeof simpleTurnBlocks>) =>
    blocks.map((block) => block.kind === "text"
      ? `text:${block.parts.map((part) => part.text).join("")}`
      : `${block.kind}:${block.id}`);

  it("shows intermediate and final text without reasoning or tool work", () => {
    expect(describeBlocks(simpleTurnBlocks([
      assistant("a1", [
        { type: "thinking", thinking: "Plan" },
        { type: "text", text: "Let me check your calendar." },
        toolCall("call-1"),
      ]),
      toolResult("r1", "call-1"),
      assistant("a2", [{ type: "text", text: "You are free at 3." }]),
    ], false))).toEqual(["text:Let me check your calendar.", "text:You are free at 3."]);
  });

  it("types while the model works and stops once it writes", () => {
    const working = [
      assistant("a1", [{ type: "text", text: "Checking." }, toolCall("call-1")]),
    ];
    expect(describeBlocks(simpleTurnBlocks(working, true))).toEqual(["text:Checking.", "typing:typing"]);
    expect(describeBlocks(simpleTurnBlocks([
      ...working,
      toolResult("r1", "call-1"),
      { ...assistant("a2", [{ type: "text", text: "Done" }]), status: "streaming" as const },
    ], true))).toEqual(["text:Checking.", "text:Done"]);
    expect(describeBlocks(simpleTurnBlocks([
      { ...assistant("a3", [{ type: "text", text: "  " }]), status: "streaming" as const },
    ], true))).toEqual(["typing:typing"]);
  });

  it("shows an interactive form only while it waits, and no typing meanwhile", () => {
    const form = toolCall("ui-1", "ui", { kind: "html", title: "Pick", html: "<p>x</p>", interactive: true });
    const waiting = [assistant("a1", [form])];
    expect(describeBlocks(simpleTurnBlocks(waiting, true))).toEqual(["ui:ui-1"]);
    expect(describeBlocks(simpleTurnBlocks([
      assistant("a1", [form]),
      { ...toolResult("r1", "ui-1"), toolName: "ui" },
    ], true))).toEqual(["typing:typing"]);
  });

  it("keeps display-only HTML as content", () => {
    const chart = toolCall("ui-2", "ui", { kind: "html", title: "Chart", html: "<p>chart</p>" });
    expect(describeBlocks(simpleTurnBlocks([
      assistant("a1", [chart]),
      { ...toolResult("r1", "ui-2"), toolName: "ui" },
      assistant("a2", [{ type: "text", text: "Here it is." }]),
    ], false))).toEqual(["ui:ui-2", "text:Here it is."]);
  });

  it("never shows question forms or their answers, and waits quietly for them", () => {
    const questions = toolCall("ui-3", "ui", {
      kind: "questions",
      title: "About you",
      questions: [{ id: "name", kind: "text", question: "What should I call you?" }],
    });
    expect(describeBlocks(simpleTurnBlocks([assistant("a1", [questions])], true))).toEqual([]);
    expect(describeBlocks(simpleTurnBlocks([
      assistant("a1", [questions]),
      { ...toolResult("r1", "ui-3"), toolName: "ui" },
      assistant("a2", [{ type: "text", text: "Nice to meet you, Ari." }]),
    ], false))).toEqual(["text:Nice to meet you, Ari."]);
  });
});

const items = [
  assistant("assistant-1", [
    { type: "thinking", thinking: "First thought" },
    toolCall("call-1"),
  ]),
  toolResult("tool-1", "call-1"),
  assistant("assistant-2", [
    { type: "thinking", thinking: "Second thought" },
    toolCall("call-2"),
    toolCall("call-3"),
  ]),
  toolResult("tool-2", "call-2"),
  toolResult("tool-3", "call-3"),
  assistant("assistant-3", [
    { type: "thinking", thinking: "Final thought" },
  ]),
] satisfies TranscriptItem[];

function assistant(
  id: string,
  content: Extract<TranscriptItem, { role: "assistant" }>["content"],
): Extract<TranscriptItem, { role: "assistant" }> {
  return {
    id,
    role: "assistant",
    content,
    model: { provider: "test", id: "test" },
    timestamp: 1_000,
    status: "complete",
    stopReason: "toolUse",
  };
}

function toolCall(
  toolCallId: string,
  toolName = "read",
  input: Extract<
    Extract<TranscriptItem, { role: "assistant" }>["content"][number],
    { type: "toolCall" }
  >["input"] = { path: `${toolCallId}.txt` },
) {
  return {
    type: "toolCall" as const,
    toolCallId,
    toolName,
    input,
  };
}

function toolResult(
  id: string,
  toolCallId: string,
): Extract<TranscriptItem, { role: "tool" }> {
  return {
    id,
    role: "tool",
    toolCallId,
    toolName: "read",
    input: { path: `${toolCallId}.txt` },
    content: [{ type: "text", text: "done" }],
    timestamp: 2_000,
    status: "complete",
    isError: false,
  };
}
