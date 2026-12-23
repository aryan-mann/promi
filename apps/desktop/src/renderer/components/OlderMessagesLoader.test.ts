// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { OlderMessagesLoader } from "./OlderMessagesLoader.js";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
  vi.unstubAllGlobals();
});

async function mount() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const observers: Array<{ notify(intersects: boolean): void; options?: IntersectionObserverInit }> = [];
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void, options?: IntersectionObserverInit) {
      observers.push({ options, notify: isIntersecting => callback([{ isIntersecting }]) });
    }
    observe() {}
    disconnect() {}
  });
  const viewport = document.body.appendChild(document.createElement("div"));
  Object.defineProperty(viewport, "clientHeight", { value: 400 });
  const slot = viewport.appendChild(document.createElement("div"));
  const mountPoint = viewport.appendChild(document.createElement("div"));
  const root = createRoot(mountPoint);
  cleanup.push(async () => { await act(async () => root.unmount()); viewport.remove(); });
  const onRequest = vi.fn();
  const render = async (props: Partial<Parameters<typeof OlderMessagesLoader>[0]> = {}) => {
    await act(async () => root.render(createElement(OlderMessagesLoader, {
      slot, loading: false, failed: false, hasLocal: false, canFetch: true, progress: 0, onRequest, ...props,
    })));
  };
  return { viewport, slot, observers, onRequest, render };
}

it("loads automatically within two screens of the top and requests only once per batch", async () => {
  const { viewport, slot, observers, onRequest, render } = await mount();
  await render();
  expect(slot.querySelector("button")).toBeNull();
  expect(observers[0]?.options).toMatchObject({ root: viewport, rootMargin: "800px 0px 0px 0px" });
  viewport.scrollTop = 890;
  observers[0]?.notify(true);
  expect(onRequest).not.toHaveBeenCalled();
  viewport.scrollTop = 700;
  observers[0]?.notify(true);
  observers[0]?.notify(true);
  expect(onRequest).toHaveBeenCalledOnce();
  await render({ progress: 8 });
  observers[0]?.notify(true); // queued callback from the disposed observer
  expect(onRequest).toHaveBeenCalledOnce();
  viewport.scrollTop = 500; // the batch still leaves less than the target buffer
  observers[1]?.notify(true);
  expect(onRequest).toHaveBeenCalledTimes(2);
  await render({ progress: 16 });
  viewport.scrollTop = 900; // stop once the buffer is filled
  observers[2]?.notify(false);
  expect(onRequest).toHaveBeenCalledTimes(2);
});

it("rearms after a page finishes and offers a retry only when loading fails", async () => {
  const { slot, observers, onRequest, render } = await mount();
  await render({ loading: true });
  expect(observers).toHaveLength(0);
  expect(slot.textContent).toContain("Loading earlier messages");
  await render({ progress: 1 });
  observers[0]?.notify(true);
  expect(onRequest).toHaveBeenCalledOnce();
  await render({ progress: 1, failed: true });
  observers[0]?.notify(true);
  expect(onRequest).toHaveBeenCalledOnce();
  const retry = slot.querySelector("button");
  expect(retry?.textContent).toBe("Retry loading earlier messages");
  await act(async () => retry?.click());
  expect(onRequest).toHaveBeenCalledTimes(2);
  await render({ progress: 2, canFetch: false });
  expect(slot.querySelector("button")).toBeNull();
});
