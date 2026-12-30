// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";
import { ReplyPicker } from "./ReplyPicker.js";
import { clearPicking, selection, setPickMode, updateEdit } from "./pick-session.js";
import { matchingPick, removePicks } from "./picks.js";

async function show(sessionId: string, content: string) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const view = document.createElement("div");
  view.dataset.pickSession = sessionId;
  const reply = document.createElement("div");
  reply.dataset.pickMessage = "7";
  reply.innerHTML = content;
  const host = document.createElement("div");
  view.append(reply, host);
  document.body.append(view);
  const root = createRoot(host);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    window.getSelection()?.removeAllRanges();
    view.remove();
    clearPicking(sessionId);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  await act(async () => root.render(createElement(ReplyPicker, { sessionId })));
  return reply;
}

async function select(node: Node | null, start: number, end: number) {
  if (!node) throw new Error("Missing passage");
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  await act(async () => {
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  });
}

async function choose(label: string) {
  const action = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-pick-ui="actions"] button'))
    .find(button => button.textContent === label);
  if (!action) throw new Error(`Missing ${label}`);
  await act(async () => action.click());
}

it("copies only the selection and reopens the exact saved passage with Pick", async () => {
  const id = "passage";
  const reply = await show(id, "<p>Launch in April.</p>");
  const text = reply.querySelector("p")?.firstChild ?? null;
  const source = "Assistant reply 7";
  const excerpt = { location: "p 1 · selection", text: "in April" };
  const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await select(text, 7, 15);
  await choose("Copy");
  expect(copy).toHaveBeenCalledExactlyOnceWith(excerpt.text);
  expect(matchingPick(id, source, excerpt)).toBeUndefined();
  await select(text, 7, 15);
  await choose("Pick");
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Save pick"]')?.click());
  const quote = matchingPick(id, source, excerpt);
  if (!quote) throw new Error("Missing quote");
  expect(quote.comment).toBe("");
  expect(selection(id).edit).toBeUndefined();
  await select(text, 7, 15);
  await act(async () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true })); });
  expect(document.activeElement?.textContent).toBe("Copy");
  await choose("Pick");
  expect(selection(id).edit?.existing).toBe(quote);
  expect(selection(id).edit?.choices[0]).toEqual(excerpt);
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Comment on pick");
  expect(document.querySelector(".pick-excerpt")?.textContent).toBe(excerpt.text);
  await act(async () => { document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  expect(selection(id).edit).toBeUndefined();
  expect(matchingPick(id, source, excerpt)).toBe(quote);
  await act(async () => removePicks(id, [quote]));
});

it("keeps a one-off note through Escape elsewhere and saves without entering manual Pick mode", async () => {
  const id = "comment";
  const reply = await show(id, "<p>Try <strong>May</strong> instead.</p>");
  await select(reply.querySelector("strong")?.firstChild ?? null, 0, 3);
  await choose("Pick");
  const edit = selection(id).edit;
  if (!edit) throw new Error("Missing comment");
  await act(async () => updateEdit(id, edit, { comment: "Too late" }));
  const composer = document.createElement("textarea");
  reply.after(composer);
  await act(async () => {
    composer.focus();
    composer.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(selection(id).edit?.comment).toBe("Too late");
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Save pick"]')?.click());
  const saved = matchingPick(id, "Assistant reply 7", { location: "p 1 · selection", text: "May" });
  if (!saved) throw new Error("Missing saved pick");
  expect(saved.comment).toBe("Too late");
  expect(selection(id).mode).toBeUndefined();
  await act(async () => removePicks(id, [saved]));
});

it("does not offer actions across controls or for another chat or preview owner", async () => {
  const id = "excluded";
  const reply = await show(id, '<p>Start<span data-pick-ui="slot">Note</span>End</p>');
  const paragraph = reply.querySelector("p");
  const actions = () => document.querySelector('[data-pick-ui="actions"]');
  await select(paragraph, 0, 3);
  expect(actions()).toBeNull();
  reply.dataset.pickSession = "other";
  await select(paragraph?.firstChild ?? null, 0, 3);
  expect(actions()).toBeNull();
  delete reply.dataset.pickSession;
  await act(async () => setPickMode(id, Symbol("preview")));
  await select(paragraph?.firstChild ?? null, 0, 3);
  expect(actions()).toBeNull();
});

it("keeps a manual table pick anchored and focused without inserting a field into the cell", async () => {
  const id = "table";
  const reply = await show(id, "<table><tbody><tr><td>1</td><td>2</td></tr></tbody></table>");
  const cell = reply.querySelector("td");
  await act(async () => setPickMode(id, "reply"));
  await act(async () => cell?.click());
  expect(selection(id).edit?.choices[0]).toEqual({ location: "td 1", text: "1" });
  expect(cell?.hasAttribute("data-pick-active")).toBe(true);
  expect(reply.querySelector("textarea")).toBeNull();
  expect(document.activeElement?.closest(".pick-note")).toBeTruthy();
});
