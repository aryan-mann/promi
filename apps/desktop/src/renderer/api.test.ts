import { z } from "zod";
import { describe, expect, it } from "vitest";

import { conversationOpenErrorMessage } from "./api.js";

describe("conversationOpenErrorMessage", () => {
  it("does not expose schema validation details", () => {
    const result = z.array(z.string()).max(1).safeParse(["one", "two"]);
    if (result.success) throw new Error("Expected validation to fail");

    expect(conversationOpenErrorMessage(result.error)).toBe(
      "Could not load this conversation. Try opening it again.",
    );
  });

  it("preserves actionable non-validation errors", () => {
    expect(conversationOpenErrorMessage(new Error("Conversation was deleted"))).toBe(
      "Conversation was deleted",
    );
  });
});
