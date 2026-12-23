import { uiToolInputSchema, type TranscriptItem, type UiToolInput } from "@promi/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { ToolWorkEntry } from "../assistant-work.js";
import { uiActivityTitle } from "../tool-presentation.js";
import { UiHtml, UiToolActivity } from "./UiToolActivity.js";
import {
  findUiQuestionsInput,
  hasSubmittedHtmlAnswer,
  parseUiResult,
  secureUiDocument,
} from "../inline-ui.js";

function entry(
  resultText?: string,
  input: UiToolInput = { kind: "html", html: "<p>Hello</p>" },
): ToolWorkEntry {
  const result: Extract<TranscriptItem, { role: "tool" }> | undefined = resultText === undefined
    ? undefined
    : {
        id: "result-ui",
        role: "tool",
        toolCallId: "call-ui",
        toolName: "ui",
        input: {},
        content: [{ type: "text", text: resultText }],
        timestamp: 2,
        status: "complete",
        isError: false,
      };
  return {
    kind: "tool",
    id: "call-ui",
    content: {
      type: "toolCall",
      toolCallId: "call-ui",
      toolName: "ui",
      input,
    },
    result,
    status: "complete",
  };
}

describe("inline UI presentation", () => {
  it("uses the authored heading and keeps informative fallbacks for older calls", () => {
    expect(uiActivityTitle(uiToolInputSchema.parse({ kind: "html", html: "<p>Plans</p>", title: "Compare pricing plans" }))).toBe("Compare pricing plans");
    expect(uiActivityTitle(uiToolInputSchema.parse({ file: "plans.html", title: " Plan comparison " }))).toBe("Plan comparison");
    expect(uiActivityTitle(uiToolInputSchema.parse({ kind: "html", html: "<p>Hello</p>" }))).toBe("HTML preview");
    expect(uiActivityTitle(uiToolInputSchema.parse({ file: "form.html", interactive: true }))).toBe("Interactive HTML");
    expect(uiActivityTitle(uiToolInputSchema.parse({ kind: "questions", questions: [{ id: "name", kind: "text", question: "Your name?" }] }))).toBe("Questions");
  });

  it("renders a requested initial height and host fullscreen action", () => {
    const markup = renderToStaticMarkup(createElement(UiToolActivity, {
      entry: entry(undefined, {
        kind: "html",
        title: "Inspect results",
        html: "<main>Results</main>",
        initialHeight: 480,
      }),
      onRespond: async () => undefined,
    }));

    expect(markup).toContain("height:480px");
    expect(markup).toContain('aria-label="Open inline content full screen"');
    expect(markup).toContain('aria-pressed="false"');
  });

  it("leaves the full-screen toggle to a surrounding header while the frame is inline", () => {
    const markup = renderToStaticMarkup(createElement(UiHtml, {
      html: "<main>Results</main>", answered: false, onRespond: async () => undefined,
      fullscreen: false, onFullscreenChange: () => undefined,
    }));
    expect(markup).toContain("<iframe");
    expect(markup).not.toContain("ui-html-fullscreen-action");
  });

  it("builds an opaque iframe document with a restrictive policy and resize bridge", () => {
    const document = secureUiDocument("<main>Hello</main>", "resize-token");

    expect(document).toContain("default-src 'none'");
    expect(document).toContain("connect-src 'none'");
    expect(document).toContain("form-action 'none'");
    expect(document).toContain("promi-ui-resize");
    expect(document).toContain("resize-token");
    expect(document).not.toContain("window.answer=");
  });

  it("injects the answer bridge only for a pending interactive call", () => {
    const document = secureUiDocument("<button>Choose</button>", "resize", "answer");

    expect(document).toContain("window.answer=");
    expect(document).toContain("promi-ui-answer");
    expect(document).toContain("answer");
  });

  it("finds the authored question title for a pending transcript interaction", () => {
    const transcript: TranscriptItem[] = [{
      id: "assistant-ui",
      role: "assistant",
      content: [{
        type: "toolCall",
        toolCallId: "call-questions",
        toolName: "ui",
        input: {
          kind: "questions",
          title: "Choose a delivery date",
          questions: [{ id: "date", kind: "text", question: "Which date?" }],
        },
      }],
      model: { provider: "test", id: "test" },
      timestamp: 1,
      status: "complete",
      stopReason: "toolUse",
    }];

    expect(findUiQuestionsInput(transcript, "call-questions")?.title)
      .toBe("Choose a delivery date");
    expect(findUiQuestionsInput(transcript, "missing")).toBeUndefined();
  });

  it("reads a durable completed result from the tool transcript", () => {
    expect(parseUiResult(entry('{"kind":"questions","value":{"name":"Aryan"}}')))
      .toEqual({ kind: "questions", value: { name: "Aryan" } });
    expect(parseUiResult(entry("not json"))).toBeUndefined();
    expect(parseUiResult(entry())).toBeUndefined();
  });

  it("distinguishes a submitted HTML answer from display and cancellation results", () => {
    expect(hasSubmittedHtmlAnswer(entry('{"kind":"html","value":"selected"}'))).toBe(true);
    expect(hasSubmittedHtmlAnswer(entry('{"kind":"html_file","value":"selected"}'))).toBe(true);
    expect(hasSubmittedHtmlAnswer(entry('{"kind":"html","displayed":true}'))).toBe(false);
    expect(hasSubmittedHtmlAnswer(entry('{"status":"cancelled"}'))).toBe(false);
  });
});
