import { expect, it } from "vitest";
import { localFilePath } from "../ChatMarkdownSource.js";
import { chatMentions, contextMention, quoteMentions } from "./context-mentions.js";
import { insertReference, replaceMention } from "./reference-mentions.js";
import { fileMentions } from "./use-context-mentions.js";

it("prefers the current project's coordinator, excludes self and archived chats, and keeps duplicate titles distinct", () => {
  const project = { id: "p", name: "Summer", archived: false, coordinatorChatId: "home" };
  const chat = { title: "Brief", archived: false, kind: "chat", lastMessageAt: 1 } as const;
  const chats = ["me", "home", "sibling", "a", "b"].map(id => ({ ...chat, id }));
  const lookup = (q: string) => chatMentions(q, "me", [...chats, { ...chat, id: "old", archived: true }], [project],
    [{ chatId: "me", projectId: "p" }, { chatId: "sibling", projectId: "p" }]);
  expect(lookup("").map(row => row.value)).toEqual(["chat:home", "chat:sibling", "chat:a", "chat:b"]);
  expect(lookup("coordinator")).toMatchObject([{ label: "Summer", kind: "coordinator", uri: "?chat=home" }]);
  expect(lookup("summer").map(row => row.value)).toEqual(["chat:home", "chat:sibling"]);
  expect(new Set(lookup("").map(row => row.description)).size).toBe(4);
});

it("keeps scoped packages and spaces in folder searches and inserts a literal file link at the caret", () => {
  const draft = 'Check @"file:/Work Docs/@org/2026 b" please';
  const cursor = draft.indexOf('" please');
  expect(contextMention(draft, cursor)).toEqual({ start: 6, term: "/Work Docs/@org/2026 b", scope: "file" });
  const path = "/Work Docs/@org/2026 b (#1).md";
  const [item] = fileMentions([{ path, name: "2026 b (#1).md", kind: "file" }], "2026 b");
  if (item?.kind !== "file") throw new Error("File not found");
  expect(localFilePath(item.uri)).toBe(path);
  expect(localFilePath("/folder/a%2Fb")).toBe("/folder/a%2Fb");
  const result = insertReference(draft, 6, cursor, item);
  expect(result.text.slice(result.cursor)).toBe(" please");
  expect(result.text).toContain(`](${item.uri})`);
  expect(contextMention("name@domain", 11)).toBeUndefined();
});

it("quotes a whole block or the requested range, preserving source case, order and draft suffix", () => {
  const reply = { source: "Assistant reply 18", blocks: [
    { location: "p 1", text: "Before the Train stops at Riverside." },
    { location: "p 2", text: "Next stop: Hill Valley. Then home." },
  ] };
  const [row] = quoteMentions("train", reply);
  expect(row).toMatchObject({ kind: "quote", source: reply.source, excerpt: reply.blocks[0], extend: '@"quote:train…' });
  expect(quoteMentions("train…Riv", reply)[0]).toMatchObject({ excerpt: { text: "Train stops at Riverside" } });
  expect(quoteMentions("train...val", reply)[0]).toMatchObject({ excerpt: { text: "Train stops at Riverside.\nNext stop: Hill Valley" } });
  expect(quoteMentions("train…before", reply)).toEqual([]);
  expect(replaceMention("Why @train?", 4, 10, "")).toEqual({ text: "Why ?", cursor: 4 });
});
