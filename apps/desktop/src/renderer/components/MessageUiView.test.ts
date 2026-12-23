import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MESSAGE_UI_CLASSES, parseMessageUi, type MessageUiDocument } from "@promi/protocol";
import { readFileSync } from "node:fs";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MessageUiView, messageUiDraftValues } from "./MessageUiView.js";

const parse = (body: string, streaming = false): MessageUiDocument => {
  const doc = parseMessageUi(`<promi:ui version="1" id="reply">${body}${streaming ? "" : "</promi:ui>"}`, [], streaming)[0];
  if (!doc) throw new Error("Missing test document");
  return doc;
};
const render = (document: MessageUiDocument, streaming = false, origin = true) => renderToStaticMarkup(createElement(MessageUiView, { document, ...(origin ? { origin: { messageId: "m-1", streaming } } : {}), canSubmit: true, submit: async () => {} }));

describe("validated native message UI", () => {
  it("renders host-loaded media placeholders without loading anything from markup", () => {
    const document = parse('<promi:html file="/work/chart.html" title="Weekly trend" height="320" /><promi:images layout="grid" title="Curves"><promi:image src="/work/a.png" alt="Training loss" caption="Run 12" /><promi:image src="/work/b.png" alt="Eval loss" /></promi:images>');
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() },
      createElement(MessageUiView, { document, origin: { messageId: "m-1", streaming: false }, canSubmit: true, submit: async () => {} })));
    expect(html).toContain('<span class="message-ui-media-title">Weekly trend</span>');
    expect(html).toContain("Loading page…");
    expect(html).toContain('aria-label="Minimize Weekly trend"');
    expect(html).toContain('aria-expanded="true"');
    expect(html).not.toContain(">Open in canvas<");
    expect(html).toContain('data-count="2"');
    expect(html).toContain("<figcaption>Run 12</figcaption>");
    expect(html).not.toContain("<iframe");
    expect(html).not.toContain("/work/a.png");
    expect(html).not.toContain("message-ui-form");
  });
  it("renders native layout/text, escapes payloads and isolates local identifiers", () => {
    const html = render(parse('<html:div id="host-root" class="flex gap-2"><html:p>&lt;script&gt;alert(1)&lt;/script&gt;</html:p></html:div>'));
    expect(html).toContain('class="flex gap-2"');
    expect(html).toContain('<section class="message-ui" ');
    expect(html).not.toContain('id="host-root"');
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
  });
  it("associates labels and controlled fields without host-global IDs", () => {
    const html = render(parse('<html:label for="name">Name</html:label><html:input id="name" name="name" value="Ari" /><promi:submit label="Reply" />'));
    const target = /for="([^"]+)"/u.exec(html)?.[1];
    expect(target).not.toBe("name");
    expect(html).toContain(`id="${target}"`);
    expect(html).toContain('value="Ari"');
    expect(html).toContain('class="message-ui message-ui-form"');
    expect(html).not.toContain("Submitting sends a reply");
    expect(html).not.toContain("<form");
  });
  it("renders forms as an open collapsible card headed by the plain-text title", () => {
    const titled = parseMessageUi('<promi:ui version="1" id="reply" title="Spec &lt;b&gt;decision&lt;/b&gt;"><html:input name="name" /><promi:submit /></promi:ui>')[0]!;
    const html = render(titled);
    expect(html).toMatch(/^<details class="message-ui message-ui-form" open=""/u);
    expect(html).toContain('<span class="message-ui-form-title">Spec &lt;b&gt;decision&lt;/b&gt;</span>');
    expect(html).not.toContain("Reply sent");
    expect(render(parse('<html:input name="name" /><promi:submit />'))).toContain('<span class="message-ui-form-title">Reply form</span>');
    expect(render(parse('<html:p>Only text</html:p>'))).not.toContain("<details");
  });
  it("starts a form folded, locked and marked sent when core has its reply receipt", () => {
    const document = parse('<html:input name="name" /><promi:submit />');
    const view = (answered: readonly string[]) => renderToStaticMarkup(createElement(MessageUiView, { document, origin: { messageId: "h-entry", streaming: false, answered }, canSubmit: true, submit: async () => {} }));
    const html = view(["reply"]);
    expect(html).toMatch(/^<details class="message-ui message-ui-form"(?! open)/u);
    expect(html).toContain('<span class="message-ui-form-tag" role="status">Reply sent</span>');
    expect(html).toMatch(/<input[^>]*disabled=""/u);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Reply sent<\/button>/u);
    expect(view(["other"])).toMatch(/^<details class="message-ui message-ui-form" open=""/u);
  });
  it("allows local drafts during streaming but never an unfinished submit", () => {
    const body = '<html:input name="name" value="default" /><promi:submit />';
    const partial = parse(body, true);
    expect(messageUiDraftValues(partial, { name: "edited" })).toEqual({ name: "edited" });
    expect(messageUiDraftValues(parse(body), { name: "edited" })).toEqual({ name: "edited" });
    const checkbox = parse('<html:input name="name" type="checkbox" />');
    expect(messageUiDraftValues(checkbox, { name: "edited" })).toEqual({ name: false });
    expect(messageUiDraftValues(checkbox, { name: true })).toEqual({ name: true });
    const html = render(partial, true);
    expect(html).toContain("Waiting for the rest");
    expect(html).toMatch(/<button[^>]+disabled/u);
    expect(html).not.toMatch(/<input[^>]+disabled/u);
  });
  it("is read-only without an assistant origin", () => {
    const html = render(parse('<html:input name="name" /><promi:submit />'), false, false);
    expect(html).toMatch(/<input[^>]+disabled/u);
    expect(html).toMatch(/<button[^>]+disabled/u);
    expect(html).toContain("read-only");
  });
  it("displays invalid markup as escaped source rather than DOM", () => {
    const html = render(parse('<html:script>unsafe()</html:script>'));
    expect(html).toContain("interface is invalid");
    expect(html).not.toContain("<script");
    expect(html).toContain("&lt;html:script&gt;");
  });
  it("defines a scoped stylesheet rule for every accepted utility", () => {
    const css = readFileSync(new URL("./message-ui.css", import.meta.url), "utf8");
    for (const name of MESSAGE_UI_CLASSES) expect(css).toContain(`.message-ui .${name} {`);
  });
  it("does not reinterpret fenced examples or opaque XML context", () => {
    const raw = '<promi:ui version="1" id="x"><html:p>Example</html:p></promi:ui>';
    for (const source of ["```xml\n" + raw + "\n```", '<promi:skill name="guide">\n' + raw + '\n</promi:skill>', '<plugin:context>\n' + raw + '\n</plugin:context>', "    " + raw]) expect(parseMessageUi(source)).toEqual([]);
    expect(parseMessageUi("<br>\n" + raw)).toHaveLength(1);
  });
});
