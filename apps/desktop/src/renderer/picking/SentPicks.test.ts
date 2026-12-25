// @vitest-environment happy-dom
import type { SentPick } from "@promi/protocol";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";

import { CanvasActionsProvider } from "../canvas/actions.js";
import { SentPicks } from "./SentPicks.js";

const reply = { source: "Assistant reply 12", location: "p 1 · selection", text: "in April", comment: "Can we do March?" };
const page = { source: "/design/launch.html", location: "button:nth-of-type(1)", text: "Book", comment: "<img src=x>" };

async function show(picks: readonly SentPick[]) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const view = document.createElement("div");
  view.dataset.pickSession = "chat";
  const host = document.createElement("div");
  view.append(host);
  document.body.append(view);
  const root = createRoot(host);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    view.remove();
    vi.unstubAllGlobals();
  });
  const openPath = vi.fn();
  await act(async () => root.render(createElement(CanvasActionsProvider, {
    value: { sessionId: "chat", open: vi.fn(), replace: vi.fn(), openPath },
    children: createElement(SentPicks, { picks }),
  })));
  const chip = host.querySelector("button");
  if (!chip) throw new Error("Missing trigger");
  await act(async () => chip.click());
  const panel = document.querySelector('[role="dialog"]');
  if (!panel) throw new Error("Missing saved picks");
  const visit = (index = 0) => act(async () => panel.querySelectorAll<HTMLButtonElement>(".sent-pick-row")[index]?.click());
  return { chip, view, openPath, panel, visit };
}

function passage(view: HTMLElement) {
  const message = document.createElement("div");
  message.dataset.pickMessage = "12";
  const paragraph = document.createElement("p");
  paragraph.textContent = "Launch in April.";
  message.append(paragraph);
  view.prepend(message);
  return paragraph;
}

it("keeps snapshots read-only and opens a local page through the canvas only on request", async () => {
  const { chip, panel, openPath, visit } = await show([reply, page]);
  expect(chip.className).toContain("sent-context-chip");
  expect(chip.children).toHaveLength(1);
  expect(chip.querySelector(":scope > span")?.textContent).toBe("2 picks");
  expect(panel.textContent).toContain(reply.comment);
  expect(panel.textContent).toContain(reply.text);
  expect(panel.textContent).toContain(page.comment);
  expect(panel.querySelector("img, iframe, input, textarea, a")).toBeNull();
  expect(openPath).not.toHaveBeenCalled();
  await visit(1);
  expect(openPath).toHaveBeenCalledExactlyOnceWith(page.source);
  expect(chip.getAttribute("aria-expanded")).toBe("false");
});

it("finds a live selection in this transcript, moves focus and highlights until blur", async () => {
  const { chip, view, visit } = await show([reply]);
  expect(chip.textContent).toBe("1 pick");
  const block = passage(view);
  const scroll = vi.spyOn(block, "scrollIntoView");
  await visit();
  expect(scroll).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(block);
  expect(block.hasAttribute("data-sent-pick-highlight")).toBe(true);
  await act(async () => chip.focus());
  expect(block.hasAttribute("data-sent-pick-highlight")).toBe(false);
  expect(block.hasAttribute("tabindex")).toBe(false);
});

it("leaves a missing snapshot readable instead of matching another view, selector or remote path", async () => {
  const { chip, view, panel, openPath, visit } = await show([
    reply, { ...reply, location: "p:first-child" }, { ...page, source: "https://example.org/launch.html" },
  ]);
  const other = document.createElement("div");
  other.dataset.pickSession = "other";
  view.before(other);
  onTestFinished(() => other.remove());
  const unrelated = passage(other);
  const changed = passage(view);
  changed.textContent = "Changed";
  await visit();
  expect(panel.querySelector('[role="status"]')?.textContent).toContain("passage");
  expect(unrelated.hasAttribute("data-sent-pick-highlight")).toBe(false);
  changed.textContent = reply.text;
  await visit(1);
  expect(changed.hasAttribute("data-sent-pick-highlight")).toBe(false);
  await visit(2);
  expect(openPath).not.toHaveBeenCalled();
  expect(panel.textContent).toContain("Source unavailable");
  expect(chip.getAttribute("aria-expanded")).toBe("true");
});
