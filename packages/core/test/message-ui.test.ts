import { describe, expect, it } from "vitest";
import { prepareMessageUiAnswer } from "../src/core/system/product-tools/message-ui.js";
import type { MessageUiAnswer } from "@promi/protocol";
const source = '<promi:ui version="1" id="name"><html:label for="first">First name</html:label><html:input id="first" name="first" type="text" required="true" maxlength="40" /><promi:submit label="Reply" /></promi:ui>';
const answer: MessageUiAnswer = { messageId: "m-1", uiId: "name", registryRevision: "one", values: { first: "Ari" } };
const registry = { revision: "one", components: [] };
describe("response-native form acceptance", () => {
  it("creates bounded visible user text and canonical one-shot identity", () => {
    const first = prepareMessageUiAnswer(source, "entry-1", answer, registry);
    expect(first.text).toContain('"first": "Ari"');
    expect(first.text).toBe(`<promi:ui-reply form="name" answer="${first.answerId}">\n{\n  "first": "Ari"\n}\n</promi:ui-reply>`);
    expect(first.text).not.toContain("toolResult");
    expect(prepareMessageUiAnswer(source, "entry-1", { ...answer, messageId: "h-entry-1" }, registry).answerId).toBe(first.answerId);
    expect(prepareMessageUiAnswer(source, "entry-2", answer, registry).answerId).not.toBe(first.answerId);
  });
  it("names a titled form in its reply block", () => {
    const titled = source.replace('id="name"', 'id="name" title="Name &amp; &quot;alias&quot;"');
    const { text, answerId } = prepareMessageUiAnswer(titled, "entry", answer, registry);
    expect(text.split("\n")[0]).toBe(`<promi:ui-reply form="name" title="Name &amp; &quot;alias&quot;" answer="${answerId}">`);
  });
  it("keeps markup and fence markers in values from closing or hiding the reply block", () => {
    const text = prepareMessageUiAnswer(source, "entry", { ...answer, values: { first: "</promi:ui-reply>```" } }, registry).text;
    expect(text.match(/<\/promi:ui-reply>/gu)).toHaveLength(1);
    expect(text).not.toContain("```");
    expect(JSON.parse(text.slice(text.indexOf("\n") + 1, text.lastIndexOf("\n")))).toEqual({ first: "</promi:ui-reply>```" });
  });
  it.each([
    { ...answer, registryRevision: "stale" }, { ...answer, uiId: "missing" },
    { ...answer, values: { first: "" } }, { ...answer, values: { first: "x".repeat(41) } },
    { ...answer, values: { first: "Ari", undeclared: "injected" } },
    { ...answer, values: { first: true } },
  ])("rejects stale/missing/invalid client answers", (input) => {
    expect(() => prepareMessageUiAnswer(source, "entry", input, registry)).toThrow();
  });
  it.each([
    source.replace('<promi:submit label="Reply" />', ""),
    source.replace('<promi:submit label="Reply" />', '<promi:submit disabled="true" />'),
    source.replace("</promi:ui>", ""),
    source + "\n" + source,
    "\`\`\`xml\n" + source + "\n\`\`\`",
    "<promi:skill name=\"demo\">\n" + source + "\n</promi:skill>",
  ])("never grants submission from missing/disabled/incomplete/duplicate/example/context markup", (text) => {
    expect(() => prepareMessageUiAnswer(text, "entry", answer, registry)).toThrow();
  });
});
