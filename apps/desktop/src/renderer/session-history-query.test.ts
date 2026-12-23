import { describe, expect, it } from "vitest";

import { mightHaveSessionHistory } from "./session-history-query.js";

describe("session history availability", () => {
  it("detects messages omitted below the legacy turn and item thresholds", () => {
    expect(mightHaveSessionHistory(
      [{ role: "user" }, { role: "assistant" }],
      3,
    )).toBe(true);
  });

  it("does not infer omitted history when metadata matches the live messages", () => {
    expect(mightHaveSessionHistory(
      [{ role: "user" }, { role: "assistant" }],
      2,
    )).toBe(false);
  });

  it("does not count tool items as durable visible-message metadata", () => {
    expect(mightHaveSessionHistory(
      [{ role: "user" }, { role: "assistant" }, { role: "tool" }],
      3,
    )).toBe(true);
  });
});
