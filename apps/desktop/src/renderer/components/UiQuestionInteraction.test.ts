import type { AppInteraction } from "@promi/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { UiQuestionInteraction } from "./UiQuestionInteraction.js";

const interaction = {
  id: "00000000-0000-4000-8000-000000000001",
  kind: "ui",
  sessionId: "chat-1",
  toolCallId: "call-ui",
  presentation: {
    kind: "questions",
    questions: [
      {
        id: "style",
        kind: "single",
        header: "Question style",
        question: "How should Promi ask?",
        description: "Choose the usual interaction style.",
        options: ["One at a time", "Combined form"],
      },
      {
        id: "context",
        kind: "text",
        question: "Anything else?",
        placeholder: "Optional context",
      },
    ],
  },
} satisfies AppInteraction;

describe("UI question interaction", () => {
  it("renders one question at a time with step navigation", () => {
    const markup = renderToStaticMarkup(createElement(UiQuestionInteraction, {
      interaction,
      title: "Choose how Promi should ask questions",
      onRespond: async () => {},
    }));

    expect(markup).toContain("interaction-card ui-question-card");
    expect(markup).toContain("Choose how Promi should ask questions");
    expect(markup).toContain("1 of 2");
    expect(markup).toContain("Question style");
    expect(markup).toContain("How should Promi ask?");
    expect(markup).toContain("One at a time");
    expect(markup).not.toContain("Optional context");
    expect(markup).toContain("0 of 2 answered");
    expect(markup).toContain("Cancel");
    expect(markup).toContain("Next");
    expect(markup).not.toContain("Submit");
    expect(markup).not.toContain("inline-ui-activity");
  });

  it("offers a free-form Other choice unless the options already include one", () => {
    const render = (options: string[]) => renderToStaticMarkup(createElement(UiQuestionInteraction, {
      interaction: {
        ...interaction,
        presentation: {
          kind: "questions",
          questions: [{ id: "size", kind: "single", question: "Size?", options }],
        },
      },
      title: "Size",
      onRespond: async () => {},
    }));

    expect(render(["Small", "Large"])).toContain("ui-question-other");
    expect(render(["Small", "other"])).not.toContain("ui-question-other");
  });

  it("shows Submit directly for a single question", () => {
    const markup = renderToStaticMarkup(createElement(UiQuestionInteraction, {
      interaction: { ...interaction, presentation: { kind: "questions", questions: interaction.presentation.questions.slice(0, 1) } },
      title: "One question",
      onRespond: async () => {},
    }));

    expect(markup).not.toContain("ui-question-steps");
    expect(markup).toContain("Question style");
    expect(markup).toContain("Submit");
    expect(markup).not.toContain("Next");
  });
});
