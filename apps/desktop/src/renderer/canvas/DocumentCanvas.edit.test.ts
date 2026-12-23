// @vitest-environment happy-dom
import type { CanvasTextFileContent } from "@promi/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { coreConnectionKey } from "../app-state-query.js";
import { CanvasActionsProvider } from "./actions.js";
import { DocumentCanvas } from "./DocumentCanvas.js";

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

function makeFile(content: string, revision: string): CanvasTextFileContent {
  return {
    kind: "text",
    name: "notes.txt",
    path: "/workspace/notes.txt",
    content,
    size: content.length,
    truncated: false,
    writable: true,
    editable: true,
    revision,
  };
}

describe("DocumentCanvas state synchronization", () => {
  it("clears matching edits without render-phase setState warnings", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    queryClient.setQueryDefaults(coreConnectionKey, { enabled: false });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);

    const canvasActions = {
      sessionId: "chat-1",
      open: () => undefined,
      openPath: () => undefined,
      replace: () => undefined,
    };

    const renderWith = (file: CanvasTextFileContent) =>
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(
          CanvasActionsProvider,
          { value: canvasActions, children: createElement(DocumentCanvas, { file }) },
        ),
      );

    act(() => {
      root!.render(renderWith(makeFile("initial text", "rev-1")));
    });

    const textarea = host.querySelector("textarea");
    expect(textarea?.value).toBe("initial text");

    // Edit text to "updated text".
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(textarea, "updated text");
      textarea!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(textarea?.value).toBe("updated text");

    // External update on disk now matches the local draft ("updated text"):
    // must clear dirty state cleanly in an effect without render-phase setState errors.
    act(() => {
      root!.render(renderWith(makeFile("updated text", "rev-2")));
    });
    expect(textarea?.value).toBe("updated text");

    // Subsequent external update on disk takes effect immediately (no zombie draft).
    act(() => {
      root!.render(renderWith(makeFile("newer disk text", "rev-3")));
    });
    expect(textarea?.value).toBe("newer disk text");

    // Ensure no React render-phase setState warning was emitted.
    const reactWarnings = errorSpy.mock.calls
      .map((args) => args.map(String).join(" "))
      .filter((message) => /Cannot update a component|Too many re-renders|setState/u.test(message));
    expect(reactWarnings).toEqual([]);

    queryClient.clear();
  });
});
