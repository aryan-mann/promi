import type { AppInteraction } from "@promi/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Interaction } from "./Interaction.js";

const confirmation = {
  id: "00000000-0000-4000-8000-000000000001",
  kind: "confirm",
  sessionId: "chat-1",
  title: "Update “Daily digest”?",
  message: "Focus the digest on unresolved work.",
  details: {
    label: "Review exact changes",
    content: JSON.stringify({ enabled: true, systemPrompt: "Be concise." }, null, 2),
    format: "json",
  },
  confirmLabel: "Update automation",
} satisfies AppInteraction;

describe("action card interaction", () => {
  it("shows the exact action before it starts and removes the start button while it runs", () => {
    const interaction = { kind: "action_card", id: confirmation.id, sessionId: "chat-1", title: "Import report", description: "Import Weekly report", buttonLabel: "Import now" } as const;
    const render = (state: "ready" | "running") => renderToStaticMarkup(createElement(Interaction, {
      interaction: { ...interaction, state }, models: [], onRespond: async () => {},
    }));
    expect(render("ready")).toContain("Import Weekly report");
    expect(render("ready")).toContain("Import now");
    expect(render("running")).toContain("In progress");
    expect(render("running")).not.toContain("Import now");
  });
});

describe("confirmation interaction", () => {
  it("shows a concise message with collapsed exact details and a semantic action", () => {
    const markup = renderToStaticMarkup(createElement(Interaction, {
      interaction: confirmation,
      models: [],
      onRespond: async () => {},
    }));

    expect(markup).toContain("confirmation-card");
    expect(markup).toContain("Focus the digest on unresolved work.");
    expect(markup).toContain("Review exact changes");
    expect(markup).toContain("systemPrompt");
    expect(markup).toContain('data-format="json"');
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).not.toContain("<summary");
    expect(markup).toContain("Cancel");
    expect(markup).toContain("Update automation");
  });

  it("opens details when no primary message is available", () => {
    const markup = renderToStaticMarkup(createElement(Interaction, {
      interaction: {
        id: "00000000-0000-4000-8000-000000000003",
        kind: "confirm",
        sessionId: "chat-1",
        title: "Review changes",
        details: {
          label: "Exact changes",
          content: "Changed value",
        },
      },
      models: [],
      onRespond: async () => {},
    }));

    expect(markup).not.toContain("card-mode");
    expect(markup).not.toContain('aria-hidden="true"');
    expect(markup).toContain("Exact changes");
    expect(markup).toContain("Changed value");
  });

  it("keeps the existing yes-or-no presentation without optional details", () => {
    const markup = renderToStaticMarkup(createElement(Interaction, {
      interaction: {
        id: "00000000-0000-4000-8000-000000000002",
        kind: "confirm",
        sessionId: "chat-1",
        title: "Continue?",
        message: "This action needs confirmation.",
      },
      models: [],
      onRespond: async () => {},
    }));

    expect(markup).toContain("This action needs confirmation.");
    expect(markup).not.toContain("<details");
    expect(markup).toContain("No");
    expect(markup).toContain("Yes");
  });
});
