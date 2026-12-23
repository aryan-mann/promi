import { describe, expect, it } from "vitest";

import { boundedWaitText, scheduledWaitCanCancel, scheduledWaitTitle, waitCheckText, waitRepeatText } from "./DeferredWaitsDialog.js";

describe("scheduled check-in presentation", () => {
  it("preserves short titles and legacy untitled one-shot/repeat fallbacks", () => {
    expect(scheduledWaitTitle({ title: "Review changes" })).toBe("Review changes");
    expect(scheduledWaitTitle({})).toBe("Check-in");
    expect(scheduledWaitTitle({ intervalMs: 300_000 })).toBe("Recurring check-in");
    expect(scheduledWaitTitle({ poll: { checkCount: 0, maxChecks: 10 } })).toBe("Condition check-in");
    expect(scheduledWaitTitle({ title: "Check CI", poll: { checkCount: 0, maxChecks: 10 } })).toBe("Check CI");
  });

  it("shows readable repeat intervals rather than internal milliseconds", () => {
    expect(waitRepeatText(300_000)).toBe("Every 5 minutes");
    expect(waitRepeatText(3_600_000)).toBe("Every 1 hour");
    expect(waitRepeatText(7_200_000)).toBe("Every 2 hours");
    expect(waitRepeatText(86_400_000)).toBe("Every 1 day");
    expect(waitRepeatText(172_800_000)).toBe("Every 2 days");
    expect(waitRepeatText(301_000)).toBe("Every 301 seconds");
  });

  it("shows used checks/limit and bounds latest observations", () => {
    expect(waitCheckText({ checkCount: 0, maxChecks: 1_000 })).toBe("Checks 0/1000");
    expect(waitCheckText({ checkCount: 10, maxChecks: 10 })).toBe("Checks 10/10");
    expect(boundedWaitText("CI is ready")).toBe("CI is ready");
    expect(boundedWaitText("n".repeat(501))).toBe(`${"n".repeat(500)}…`);
  });

  it("keeps in-flight until/repeat waits cancellable without changing one-shot delivery rules", () => {
    expect(scheduledWaitCanCancel({ status: "pending" })).toBe(true);
    expect(scheduledWaitCanCancel({ status: "delivering" })).toBe(false);
    expect(scheduledWaitCanCancel({ status: "delivering", intervalMs: 300_000 })).toBe(true);
    expect(scheduledWaitCanCancel({ status: "delivering", poll: { checkCount: 2, maxChecks: 10 } })).toBe(true);
  });
});
