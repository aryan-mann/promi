// @vitest-environment happy-dom
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { closeImageLightbox, LightboxImage, openImageLightbox } from "./ImageLightbox.js";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let viewport: HTMLDivElement | undefined;

afterEach(() => {
  act(() => {
    closeImageLightbox();
  });
  viewport?.remove();
  viewport = undefined;
  vi.restoreAllMocks();
});

function createLightboxImg(src: string, alt: string): HTMLImageElement {
  const img = document.createElement("img");
  img.src = src;
  img.alt = alt;
  img.setAttribute("data-lightbox-image", "");
  Object.defineProperty(img, "complete", { value: true, configurable: true });
  Object.defineProperty(img, "naturalWidth", { value: 400, configurable: true });
  Object.defineProperty(img, "naturalHeight", { value: 300, configurable: true });
  return img;
}

describe("LightboxImage", () => {
  it("renders a labelled trigger around a marked image", () => {
    const markup = renderToStaticMarkup(createElement(LightboxImage, {
      src: "blob:loss",
      alt: "Training loss",
      caption: "Training",
      className: "chat-image",
    }));

    expect(markup).toContain("lightbox-trigger");
    expect(markup).toContain('aria-label="Open image: Training loss"');
    expect(markup).toContain('data-lightbox-image=""');
    expect(markup).toContain('data-lightbox-caption="Training"');
    expect(markup).toContain('class="chat-image"');
  });
});

describe("openImageLightbox lifecycle", () => {
  it("survives rapid close-then-reopen without letting a stale close unmount the new lightbox", async () => {
    viewport = document.createElement("div");
    viewport.className = "transcript-viewport";
    const first = createLightboxImg("blob:first", "First image");
    const second = createLightboxImg("blob:second", "Second image");
    viewport.append(first, second);
    document.body.append(viewport);

    // Open lightbox #1 on first image.
    act(() => {
      openImageLightbox(first);
    });
    const closeBtn = document.querySelector('[aria-label="Close"]') as HTMLButtonElement | null;
    expect(closeBtn).not.toBeNull();
    expect(document.querySelector('[role="dialog"] img')?.getAttribute("src")).toBe("blob:first");

    // Begin closing lightbox #1 and immediately reopen on second image before close settles.
    await act(async () => {
      closeBtn!.click();
      openImageLightbox(second);
      await Promise.resolve();
      await Promise.resolve();
    });

    const activeDialog = document.querySelector('[role="dialog"]');
    expect(activeDialog).not.toBeNull();
    expect(activeDialog?.querySelector("img")?.getAttribute("src")).toBe("blob:second");

    // Explicit cleanup removes the detached lightbox cleanly.
    act(() => {
      closeImageLightbox();
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("ignores a trigger image outside any lightbox selector match without leaving an empty overlay mounted", () => {
    const plainImg = document.createElement("img");
    plainImg.src = "blob:unmarked";
    document.body.append(plainImg);
    act(() => {
      openImageLightbox(plainImg);
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    plainImg.remove();
  });
});
