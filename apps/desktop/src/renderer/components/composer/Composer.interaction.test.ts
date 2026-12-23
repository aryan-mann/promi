// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Composer } from "../Composer.js";

vi.mock("../../app-state-query.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../app-state-query.js")>(),
  useCoreConnection: () => undefined,
}));

describe("composer draft and keyboard admission", () => {
  let host: HTMLDivElement;
  let root: Root;
  let client: QueryClient;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    client = new QueryClient();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
    vi.unstubAllGlobals();
  });

  async function renderComposer(props: Partial<ComponentProps<typeof Composer>>): Promise<void> {
    await act(async () => root.render(createElement(QueryClientProvider, { client }, createElement(Composer, {
      streaming: false,
      interruptible: false,
      commands: [],
      notices: [],
      costHistory: [],
      onDraftApplied: () => {},
      onSend: async () => true,
      onStop: () => {},
      ...props,
    }))));
  }

  function field(): HTMLTextAreaElement {
    const element = host.querySelector("textarea[data-testid='composer-input']");
    if (!(element instanceof HTMLTextAreaElement)) throw new Error("Missing composer field");
    return element;
  }

  async function press(key: string, modifiers: KeyboardEventInit = {}): Promise<void> {
    await act(async () => field().dispatchEvent(new KeyboardEvent("keydown", {
      key, bubbles: true, cancelable: true, ...modifiers,
    })));
  }

  it("steers with Enter and queues the same draft with Alt+Enter", async () => {
    const onSteer = vi.fn(async () => false);
    const onSend = vi.fn(async () => true);
    await renderComposer({
      streaming: true,
      interruptible: true,
      draft: { id: 1, text: "Next steps" },
      onSteer,
      onSend,
    });

    await press("Enter", { shiftKey: true });
    expect(onSteer).not.toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();
    await press("Enter");
    expect(onSteer).toHaveBeenCalledExactlyOnceWith("Next steps", [], "default");
    expect(field().value).toBe("Next steps");
    await press("Enter", { altKey: true });
    expect(onSend).toHaveBeenCalledExactlyOnceWith("Next steps", []);
    expect(field().value).toBe("");
  });

  it("completes a slash command with Tab without submitting it", async () => {
    const onSend = vi.fn(async () => true);
    await renderComposer({
      commands: [{ name: "compact", description: "Compact", source: "command" }],
      draft: { id: 1, text: "/com" },
      onSend,
    });

    await press("Tab");
    expect(field().value).toBe("/compact ");
    expect(onSend).not.toHaveBeenCalled();
    await press("Enter");
    expect(onSend).toHaveBeenCalledExactlyOnceWith("/compact", []);
  });

  it("keeps retained images after a declined send and strips preview identity on retry", async () => {
    const image = { data: "aW1hZ2U=", mimeType: "image/png" } as const;
    const onSend = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await renderComposer({ draft: { id: 1, text: "", images: [image] }, onSend });

    expect(host.querySelector(".composer-image-preview")).not.toBeNull();
    await press("Enter");
    expect(host.querySelector(".composer-image-preview")).not.toBeNull();
    await press("Enter");
    expect(onSend.mock.calls.map(([, images]) => images)).toEqual([[image], [image]]);
    expect(host.querySelector(".composer-image-preview")).toBeNull();
  });
});
