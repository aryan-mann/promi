// @vitest-environment happy-dom
import type { AppInteraction } from "@promi/protocol";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { UiHtml } from "./UiToolActivity.js";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement | undefined;
let root: ReturnType<typeof createRoot> | undefined;

afterEach(() => {
  if (root) {
    act(() => root?.unmount());
    root = undefined;
  }
  host?.remove();
  host = undefined;
  vi.restoreAllMocks();
});

describe("UiHtml failure & cancellation recovery", () => {
  it("does not permanently lock out submission when onRespond fails or resolves without persisting", async () => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);

    const interaction: Extract<AppInteraction, { kind: "ui" }> = {
      id: "ui-1",
      sessionId: "chat-1",
      kind: "ui",
      toolCallId: "call-ui-1",
      presentation: { kind: "html", html: "<p>Pick an option</p>", interactive: true, token: "tok-1" },
    };

    const onRespond = vi.fn()
      .mockRejectedValueOnce(new Error("Network temporarily unavailable"))
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined);

    act(() => {
      root!.render(createElement(UiHtml, {
        html: "<p>Pick an option</p>",
        interaction,
        answered: false,
        onRespond,
      }));
    });

    const cancelButton = () =>
      Array.from(host!.querySelectorAll("button")).find((button) => button.textContent?.includes("Cancel"));

    // First attempt rejects: error appears and control unlocks so the user can retry.
    await act(async () => {
      cancelButton()!.click();
      await Promise.resolve();
    });
    expect(onRespond).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Network temporarily unavailable");
    expect(cancelButton()?.disabled).toBe(false);

    // Second attempt resolves without error (e.g. parent caught & surfaced toast without updating `answered`):
    // control still unlocks instead of locking permanently.
    await act(async () => {
      cancelButton()!.click();
      await Promise.resolve();
    });
    expect(onRespond).toHaveBeenCalledTimes(2);
    expect(cancelButton()?.disabled).toBe(false);

    // Third attempt succeeds cleanly.
    await act(async () => {
      cancelButton()!.click();
      await Promise.resolve();
    });
    expect(onRespond).toHaveBeenCalledTimes(3);
  });
});
