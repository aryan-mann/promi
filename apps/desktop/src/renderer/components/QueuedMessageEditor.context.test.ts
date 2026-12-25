// @vitest-environment happy-dom
import { formatPromptContext, formatSentPicks, type PendingWorkItem } from "@promi/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { PendingWork } from "./PendingWork.js";

const edit = vi.hoisted(() => vi.fn());
vi.mock("@promi/client", () => ({
  editQueuedMessage: edit, removeQueuedMessage: vi.fn(), reorderPendingWork: vi.fn(), sendQueuedMessages: vi.fn(),
}));
vi.mock("../app-state-query.js", () => ({ useCoreConnection: () => ({ serverId: "test" }) }));

const picks = formatSentPicks([{ source: "Assistant reply d-31-0", location: "Paragraph 1", text: "Excerpt", comment: "Keep" }]);
const source = `My note\n\n${picks}\n\n<promi:attachment name="plan.png" path="/uploads/file" inline-image="0" />`;

async function renderQueue(text: string) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  edit.mockClear();
  const client = new QueryClient();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  async function render(text: string) {
    const item: PendingWorkItem = { kind: "message", id: "id", text, imageCount: 1, status: "queued", canEdit: true };
    await act(async () => root.render(createElement(QueryClientProvider, { client },
      createElement(PendingWork, { items: [item], sessionId: "chat", interrupting: false }))));
  }
  await render(text);
  return { render, async [Symbol.asyncDispose]() {
    await act(async () => root.unmount());
    client.clear();
    container.remove();
    vi.unstubAllGlobals();
  } };
}

function button(label: string) {
  const found = [...document.querySelectorAll("button")].find(node => node.getAttribute("aria-label") === label || node.textContent === label);
  if (!found) throw new Error(`Missing ${label}`);
  return found;
}

async function changeNote() {
  await act(async () => button("Edit queued message").click());
  const field = document.querySelector("textarea");
  if (!field) throw new Error("Missing message field");
  expect(field.value).toBe("My note");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(field, "New note");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return field;
}

it("previews context with images and submits the full original alongside the lossless edit", async () => {
  await using queue = await renderQueue(source);
  expect(document.querySelector(".queued-message-title p")?.getAttribute("title")).toBe("My note\n\n1 pick\n\nplan.png");
  await changeNote();
  expect(document.body.textContent).not.toContain("d-31-0");
  const summary = document.querySelector("summary");
  if (!summary) throw new Error("Missing context disclosure");
  await act(async () => summary.click());
  expect(document.querySelector("details pre")?.textContent).toBe(picks);
  await act(async () => button("Save").click());
  expect(edit).toHaveBeenCalledExactlyOnceWith({ serverId: "test" }, "chat", "id", {
    text: source.replace("My note", "New note"), expectedText: source,
  });
});

it("keeps the draft but blocks saving if only hidden context changes", async () => {
  await using queue = await renderQueue(source);
  const field = await changeNote();
  await queue.render(source.replace("d-31-0", "d-32-0"));
  expect(button("Save").disabled).toBe(true);
  expect(document.querySelector("[role=alert]")?.textContent).toContain("changed elsewhere");
  expect(field.value).toBe("New note");
  expect(edit).not.toHaveBeenCalled();
});

it("requires an explicit choice to edit expanded instructions", async () => {
  const raw = formatPromptContext("review", "Internal instructions", "Only this part");
  await using queue = await renderQueue(raw);
  await act(async () => button("Edit queued message").click());
  expect(document.querySelector("textarea")).toBeNull();
  expect(document.body.textContent).not.toContain("Internal instructions");
  await act(async () => button("Edit original template").click());
  expect(document.querySelector("textarea")?.value).toBe(raw);
  expect(button("Save").disabled).toBe(true);
});
