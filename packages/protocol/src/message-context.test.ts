import { expect, it } from "vitest";
import { escapeMessageMarkup, renderMessageContext, type MessageRenderRules } from "./message-context.js";

it("places higher priority rules farther from the body and breaks ties by rule key", () => {
  const rules = {
    outer: { placement: "prefix", template: "O", priority: 90 },
    zoom: { placement: "prefix", template: "Z" },
    detail: { placement: "prefix", template: "{{note}}" },
    innerEnd: { placement: "suffix", template: "i", priority: 10 },
    outerEnd: { placement: "suffix", template: "o", priority: 90 },
  } satisfies MessageRenderRules;
  expect(renderMessageContext("body", { zoom: {}, outerEnd: {}, detail: { note: "D" }, outer: {}, innerEnd: {} }, rules, "model"))
    .toEqual({ prefix: "ODZ", body: "body", suffix: "io", bodyConflict: false });
});

it("combines a model-only timing prefix with the chat-only chip body, escaping inserted text once", () => {
  const rules = {
    timing: { model: { placement: "prefix", template: "{{time}}\n", priority: 90 } },
    wrapUp: { placement: "prefix", template: "Wrap up.\n", chat: { placement: "body", template: "<chip>{{content}}</chip>" } },
    hiddenInChat: { placement: "suffix", template: "model only", chat: null },
  } satisfies MessageRenderRules;
  const context = { timing: { time: "4 seconds" }, wrapUp: {}, hiddenInChat: {} };
  const content = "</chip> {{time}} is literal";
  expect(renderMessageContext(content, context, rules, "chat", escapeMessageMarkup)).toEqual({
    prefix: "", body: "<chip>&lt;/chip&gt; {{time}} is literal</chip>", suffix: "", bodyConflict: false,
  });
  expect(renderMessageContext(content, context, rules, "model")).toEqual({
    prefix: "4 seconds\nWrap up.\n", body: content, suffix: "model only", bodyConflict: false,
  });
  expect(renderMessageContext(content, {}, rules, "chat", escapeMessageMarkup).body).toBe(content);
});

it("preserves the original body on competing templates even if one has higher priority", () => {
  const rules = {
    first: { placement: "body", template: "<chip>{{content}}</chip>" },
    second: { placement: "body", template: "<tile />", priority: 99 },
    duplicate: { placement: "prefix", template: "{{content}}" },
  } satisfies MessageRenderRules;
  expect(renderMessageContext("original", { first: {}, second: {}, duplicate: {} }, rules, "chat")).toEqual({
    prefix: "", body: "original", suffix: "", bodyConflict: true,
  });
});
