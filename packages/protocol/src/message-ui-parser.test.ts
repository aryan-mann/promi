import { describe, expect, it } from "vitest";
import { MESSAGE_UI_LIMITS, type MessageComponent, type MessageUiDocument } from "./message-ui.js";
import { describeMessageUiComponents, MESSAGE_UI_CLASSES, MESSAGE_UI_ELEMENTS, messageUiFields, parseMessageUi, validateMessageComponentTemplates, validateMessageUiAnswer } from "./message-ui-parser.js";
const envelope = (body: string, id = "example") => `<promi:ui version="1" id="${id}">${body}</promi:ui>`;
const document = (body: string, components: readonly MessageComponent[] = []) => parseMessageUi(envelope(body), components)[0]!;
const component = (name: string, template: string, overrides: Partial<MessageComponent> = {}): MessageComponent => ({
  name, template, description: "A safe card", contractVersion: 1, generation: "test-generation", children: false,
  props: { type: "object", properties: {}, required: [], additionalProperties: false }, ...overrides,
});
const card = component("demo:card", '<html:section class="p-2 border"><html:strong>{{heading}}</html:strong><promi:children/></html:section>', {
  children: true, props: { type: "object", additionalProperties: false, required: ["heading"], properties: { heading: { type: "string", maxLength: 100 } } },
});
describe("bounded native message UI", () => {
  it("preserves exact ranges and ignores fenced examples and inline prose", () => {
    const raw = envelope('<html:p>Hello &amp; welcome</html:p>');
    const prefix = `Intro\n\n\`\`\`xml\n${raw}\n\`\`\`\n~~~xml\n${raw}\n~~~\nInline ${raw}\n\n`;
    const source = `${prefix}${raw}\nAfter\n${envelope('<html:hr/>', "second")}`;
    const docs = parseMessageUi(source);
    expect(docs).toHaveLength(2);
    expect(docs[0]).toMatchObject({ start: prefix.length, end: prefix.length + raw.length, raw, complete: true, errors: [] });
    expect(source.slice(docs[0]!.start, docs[0]!.end)).toBe(raw);
    expect(docs[0]!.nodes[0]).toMatchObject({ name: "html:p", children: [{ text: "Hello & welcome" }] });
  });
  it("renders a validated opening shell, buffers unfinished tags, and retains keys across chunks", () => {
    const prefix = '<promi:ui version="1" id="stream"><html:section class="p-2"><html:p>First</html:p>';
    const partial = parseMessageUi(`${prefix}<html:input name="`, [], true)[0]!;
    const full = parseMessageUi(`${prefix}<html:input name="answer"/></html:section></promi:ui>`)[0]!;
    expect(partial).toMatchObject({ complete: false, errors: [] });
    expect(partial.nodes[0]!.key).toBe(full.nodes[0]!.key);
    expect(partial.nodes[0]).toMatchObject({ complete: false, children: [{ name: "html:p" }] });
    expect(parseMessageUi('<promi:ui version="1" id="', [], true)).toEqual([]);
    expect(parseMessageUi(prefix)[0]!.nodes).toEqual([]);
    expect(validateMessageUiAnswer(partial, {})).not.toEqual([]);
  });
  it("buffers partial entities and does not reinterpret plain text as a template", () => {
    const partial = parseMessageUi('<promi:ui version="1" id="x"><html:p>A &am', [], true)[0]!;
    expect(partial.errors).toEqual([]);
    expect(partial.nodes[0]).toMatchObject({ children: [{ text: "A " }] });
    expect(document('<html:p>{{literal}}</html:p>').errors).toEqual([]);
    expect(document('<html:p>&#x1f642;</html:p>').nodes[0]).toMatchObject({ children: [{ text: "🙂" }] });
  });
  it.each([
    '<div/>', '<html:script/>', '<html:img src="https://example.com"/>', '<html:a href="/"/>', '<html:svg/>', '<html:form/>',
    '<html:div style="color:red"/>', '<html:div onclick="run()"/>', '<html:div class="fixed"/>', '<html:div class="p-[20px]"/>',
    '<html:div id="host:root"/>', '<html:input name="f" type="file"/>', '<html:button/>', '<html:button type="submit"/>',
    '<html:button type="button" action="save"/>', '<promi:children/>', '<!DOCTYPE html>', '<!-- comment -->', '<?xml version="1.0"?>',
    '<html:p>&external;</html:p>', '<html:p>&#0;</html:p>', '<html:div class="p-1" class="p-2"/>', '<html:div class=p-1/>',
    '<html:p></html:div>', '<html:input name="a"><html:span/></html:input>', '<html:table><html:div/></html:table>',
    '<html:td>orphan</html:td>', '<html:select name="s"><html:p/></html:select>',
    '<html:button type="button"><html:button type="button"/></html:button>',
  ])("fails closed for unsafe or malformed markup: %s", body => {
    const doc = document(body); expect(doc.errors.length).toBeGreaterThan(0); expect(doc.nodes).toEqual([]);
  });
  it("requires the exclusive versioned envelope and unique ids", () => {
    expect(parseMessageUi('<promi:ui id="x"><html:p/></promi:ui>')[0]!.errors.length).toBeGreaterThan(0);
    expect(parseMessageUi('<promi:ui version="2" id="x"></promi:ui>')[0]!.nodes).toEqual([]);
    expect(parseMessageUi(`${envelope("")}\n${envelope("")}`)[1]!.errors).toContain("Duplicate UI id");
    expect(parseMessageUi('<ui><html:p/></ui>')).toEqual([]);
  });
  it("accepts an optional plain-text title and rejects empty, oversized or unknown envelope attributes", () => {
    const titled = parseMessageUi('<promi:ui version="1" id="x" title=" Spec &amp; scope "><html:p/></promi:ui>')[0]!;
    expect(titled).toMatchObject({ id: "x", title: "Spec & scope", errors: [] });
    expect(parseMessageUi(envelope("<html:p/>"))[0]!).not.toHaveProperty("title");
    expect(parseMessageUi('<promi:ui version="1" id="x" title="Start"><html:p>', [], true)[0]!).toMatchObject({ title: "Start", complete: false, errors: [] });
    for (const attributes of ['title="  "', `title="${"x".repeat(121)}"`, 'subtitle="x"']) {
      const doc = parseMessageUi(`<promi:ui version="1" id="x" ${attributes}><html:p/></promi:ui>`)[0]!;
      expect(doc.errors.length).toBeGreaterThan(0);
      expect(doc).not.toHaveProperty("title");
    }
  });
  it("bounds bytes, nodes, depth, values and attributes", () => {
    for (const body of [
      "x".repeat(MESSAGE_UI_LIMITS.bytes), '<html:br/>'.repeat(MESSAGE_UI_LIMITS.nodes + 1),
      '<html:div>'.repeat(MESSAGE_UI_LIMITS.depth + 1) + '</html:div>'.repeat(MESSAGE_UI_LIMITS.depth + 1),
      `<html:div title="${"x".repeat(MESSAGE_UI_LIMITS.value + 1)}"/>`,
      `<html:div ${Array.from({ length: MESSAGE_UI_LIMITS.attributes + 1 }, (_, i) => `a${i}="x"`).join(" ")}/>`]) {
      expect(document(body).nodes).toEqual([]); expect(document(body).errors.length).toBeGreaterThan(0);
    }
  });
  it("exports only namespaced native definitions and scoped classes", () => {
    expect(Object.keys(MESSAGE_UI_ELEMENTS).every(name => name.startsWith("html:") || ["promi:submit", "promi:html", "promi:images", "promi:image"].includes(name))).toBe(true);
    expect(MESSAGE_UI_CLASSES).toContain("gap-6"); expect(MESSAGE_UI_CLASSES).not.toContain("fixed");
  });
});
describe("declarative component templates", () => {
  it("expands typed text and attribute bindings structurally, preserving literal hostile text", () => {
    const doc = document('<demo:card heading="&lt;html:script&gt;"><html:p>Child</html:p></demo:card>', [card]);
    expect(doc.errors).toEqual([]);
    expect(doc.nodes[0]).toMatchObject({ name: "html:section", children: [{ name: "html:strong", children: [{ text: "<html:script>" }] }, { name: "html:p", children: [{ text: "Child" }] }] });
    const second = document('<demo:card heading="Other"><html:p>Child</html:p></demo:card>', [card]);
    expect(second.nodes[0]!.key).toBe(doc.nodes[0]!.key);
  });
  it("validates numeric, boolean, enum, default and required props", () => {
    const typed = component("demo:typed", '<html:input name="n" type="number" max="{{limit}}"/><html:input name="yes" type="checkbox" checked="{{enabled}}"/><html:p>{{tone}}</html:p>', {
      props: { type: "object", additionalProperties: false, required: ["limit"], properties: {
        limit: { type: "number", minimum: 1, maximum: 10 }, enabled: { type: "boolean", default: true }, tone: { type: "string", enum: ["quiet", "bold"], default: "quiet" },
      } },
    });
    expect(document('<demo:typed limit="5"/>', [typed]).errors).toEqual([]);
    for (const invocation of ['<demo:typed/>', '<demo:typed limit="Infinity"/>', '<demo:typed limit="11"/>', '<demo:typed limit="5" enabled="yes"/>', '<demo:typed limit="5" tone="loud"/>', '<demo:typed limit="5" extra="x"/>']) expect(document(invocation, [typed]).errors.length).toBeGreaterThan(0);
    expect(() => validateMessageComponentTemplates([component("demo:bad", '<html:p/>', { props: { type: "object", additionalProperties: false, required: [], properties: { x: { type: "number", default: 99, maximum: 10 } } } })])).toThrow();
  });
  it("permits finite same-plugin composition but rejects cycles and cross-plugin calls", () => {
    const inner = component("demo:inner", '<html:p>Inner</html:p>');
    const outer = component("demo:outer", '<html:section><demo:inner/></html:section>');
    expect(document('<demo:outer/>', [outer, inner]).errors).toEqual([]);
    expect(() => validateMessageComponentTemplates([component("demo:a", '<demo:b/>'), component("demo:b", '<demo:a/>')])).toThrow(/cycle/u);
    expect(() => validateMessageComponentTemplates([component("demo:a", '<other:b/>'), component("other:b", '<html:p/>')])).toThrow(/Cross-plugin/u);
  });
  it.each([
    '<promi:submit fields="{{heading}}"/>',
    '<html:p>{{unknown}}</html:p>', '<html:p>{{heading}} {{broken</html:p>', '<html:{{heading}}/>', '<html:script/>', '<html:table><html:p/></html:table>',
  ])("rejects unsafe templates before receiving incoming data: %s", template => {
    expect(() => validateMessageComponentTemplates([{ ...card, children: false, template }])).toThrow();
  });
  it("validates structural identifier/class bindings after scalar expansion", () => {
    const field = component("demo:field", '<html:div class="{{layout}}"><html:label for="{{name}}">Field</html:label><html:input id="{{name}}" name="{{name}}" /></html:div>', { props: { type: "object", additionalProperties: false, required: ["name", "layout"], properties: { name: { type: "string" }, layout: { type: "string" } } } });
    expect(document('<demo:field name="first" layout="flex gap-2"/>', [field]).errors).toEqual([]);
    expect(document('<demo:field name="host:root" layout="flex"/>', [field]).errors.length).toBeGreaterThan(0);
    expect(document('<demo:field name="first" layout="fixed inset-0"/>', [field]).errors.length).toBeGreaterThan(0);
  });
  it("requires exactly one declared slot and rejects children by default", () => {
    expect(() => validateMessageComponentTemplates([{ ...card, template: '<html:p/>' }])).toThrow();
    expect(() => validateMessageComponentTemplates([{ ...card, template: '<promi:children/><promi:children/>' }])).toThrow();
    expect(() => validateMessageComponentTemplates([component("demo:no", '<promi:children/>')])).toThrow();
    expect(document('<demo:no><html:p/></demo:no>', [component("demo:no", '<html:p/>')]).errors.length).toBeGreaterThan(0);
  });
  it("bounds exponential expansion independently of source size", () => {
    const registry = Array.from({ length: 12 }, (_, index) => component(`demo:c${index}`, index === 11 ? '<html:p>Leaf</html:p>' : `<demo:c${index + 1}/><demo:c${index + 1}/>`));
    expect(() => validateMessageComponentTemplates(registry)).toThrow(/limit/u);
  });
  it("generates a deterministic guide irrespective of registry order", () => {
    const other = component("demo:other", '<html:p/>');
    expect(describeMessageUiComponents([card, other])).toBe(describeMessageUiComponents([other, card]));
    expect(describeMessageUiComponents([card])).toContain('version="1"');
  });
});
describe("field extraction and answer validation", () => {
  const body = '<html:label for="title">Title</html:label><html:input id="title" name="title" required="true" maxlength="5"/><html:input name="count" type="number" min="1" max="3"/><html:input name="consent" type="checkbox" required="true"/><html:select name="color"><html:option value="red">Red</html:option><html:option value="blue">Blue</html:option></html:select><html:textarea name="notes">Initial</html:textarea><promi:submit label="Send"/>';
  const valid = { title: "Hello", count: "2", consent: true, color: "red", notes: "Fine" };
  it("extracts controlled defaults and validates a complete form", () => {
    const doc = document(body); expect(doc.errors).toEqual([]);
    expect(messageUiFields(doc)).toMatchObject([{ name: "title", kind: "text", required: true }, { name: "count", minimum: 1, maximum: 3 }, { name: "consent", initialValue: false }, { name: "color", options: ["red", "blue"], initialValue: "red" }, { name: "notes", initialValue: "Initial" }]);
    expect(validateMessageUiAnswer(doc, valid)).toEqual([]);
  });
  it("rejects missing, extra, incorrectly typed, oversized and out-of-range values", () => {
    const doc = document(body);
    for (const values of [{ ...valid, count: "NaN" }, { ...valid, count: "Infinity" }, { ...valid, count: "4" }, { ...valid, count: " " }, { ...valid, title: "Longer" }, { ...valid, title: "" }, { ...valid, consent: false }, { ...valid, consent: "true" }, { ...valid, color: "green" }, { ...valid, extra: "host" }, {}]) expect(validateMessageUiAnswer(doc, values).length).toBeGreaterThan(0);
  });
  it.each(['<html:input name="same"/><html:input name="same"/>', '<html:input/>', '<html:input name="host:field"/>', '<html:input name="x" disabled="true"/>', '<html:input name="x" min="4" max="1"/>', '<promi:submit fields="missing"/>'])("rejects invalid field workflows: %s", input => {
    expect(document(input).errors.length).toBeGreaterThan(0);
  });
  it("revalidates duplicates and bounds in manually supplied documents", () => {
    const doc = document('<html:input name="x"/>');
    const duplicate: MessageUiDocument = { ...doc, nodes: [...doc.nodes, ...doc.nodes] };
    expect(() => messageUiFields(duplicate)).toThrow(/duplicate/u);
    expect(validateMessageUiAnswer(duplicate, { x: "a" }).length).toBeGreaterThan(0);
  });
  it("excludes disabled select options from acceptable answers", () => {
    const doc = document('<html:select name="x"><html:option value="a">A</html:option><html:option value="b" disabled="true">B</html:option></html:select>');
    expect(validateMessageUiAnswer(doc, { x: "a" })).toEqual([]);
    expect(validateMessageUiAnswer(doc, { x: "b" }).length).toBeGreaterThan(0);
  });
});
describe("host-loaded media", () => {
  it("shows a bare media tag on its own line as a display-only envelope", () => {
    // Parser-only example: acceptance does not claim that this page ships with Promi.
    const source = 'Here it is:\n\n<promi:html file="promi://guide.html" title="Guide" height="640" />\n\nEnjoy.';
    const [page] = parseMessageUi(source);
    expect(page).toMatchObject({ id: `media-${source.indexOf("<promi:html")}`, complete: true, errors: [] });
    expect(page!.raw).toBe('<promi:html file="promi://guide.html" title="Guide" height="640" />');
    expect(page!.nodes[0]).toMatchObject({ name: "promi:html", attributes: { file: "promi://guide.html" } });
    const grid = parseMessageUi('<promi:images title="Curves">\n  <promi:image src="/work/a.png" alt="A"/>\n</promi:images>\n');
    expect(grid).toHaveLength(1);
    expect(grid[0]!.nodes[0]).toMatchObject({ name: "promi:images" });
    expect(parseMessageUi('<promi:image src="/work/a.png" alt="A" />')[0]!.errors).toEqual([]);
    // Fenced examples, inline mentions and invalid paths stay text or fail closed.
    expect(parseMessageUi('```xml\n<promi:html file="/work/a.html" />\n```')).toEqual([]);
    expect(parseMessageUi('Use <promi:html file="/work/a.html" /> here')).toEqual([]);
    expect(parseMessageUi('<promi:html file="https://example.com/a.html" />')[0]!.errors.length).toBeGreaterThan(0);
    // While streaming, a half-written tag is held back rather than shown broken.
    expect(parseMessageUi('<promi:html file="promi://gu', [], true)).toEqual([]);
  });

  it("accepts absolute local HTML files and images", () => {
    const html = document('<promi:html file="/work/chart.html" title="Weekly trend" height="320"/>');
    expect(html.errors).toEqual([]);
    expect(html.nodes[0]).toMatchObject({ name: "promi:html", attributes: { file: "/work/chart.html", height: "320" } });
    const grid = document('<promi:images layout="grid" title="Curves">\n  <promi:image src="/work/a.png" alt="Training loss" caption="Run 12"/>\n  <promi:image src="/work/b.png" alt="Eval loss"/>\n</promi:images>');
    expect(grid.errors).toEqual([]);
    expect(grid.nodes[0]).toMatchObject({ name: "promi:images", children: expect.arrayContaining([expect.objectContaining({ name: "promi:image" })]) });
    expect(document('<html:div><promi:image src="/work/a.png" alt="A"/></html:div>').errors).toEqual([]);
    expect(messageUiFields(grid)).toEqual([]);
    expect(document('<promi:html file="promi://guide.html" title="Guide" height="640"/>').errors).toEqual([]);
  });
  it.each([
    '<promi:html file="chart.html"/>',
    '<promi:html file="https://example.com/chart.html"/>',
    '<promi:html file="//host/chart.html"/>',
    '<promi:html file="/work/chart.js"/>',
    '<promi:html file="promi://../secret.html"/>',
    '<promi:html file="promi://start.md"/>',
    '<promi:image src="promi://guide.html" alt="Guide"/>',
    '<promi:html file="/work/chart.html" height="40"/>',
    '<promi:html file="/work/chart.html" height="1000"/>',
    '<promi:html file="/work/chart.html">text</promi:html>',
    '<promi:image src="https://example.com/a.png" alt="A"/>',
    '<promi:image src="data:image/png;base64,AAAA" alt="A"/>',
    '<promi:image src="/work/a.png"/>',
    '<promi:image src="/work/a.png" alt=" "/>',
    '<promi:images layout="carousel"><promi:image src="/work/a.png" alt="A"/></promi:images>',
    '<promi:images><html:p>Not an image</html:p></promi:images>',
    '<html:p><promi:image src="/work/a.png" alt="A"/></html:p>',
  ])("rejects unsafe or malformed media: %s", input => {
    expect(document(input).errors.length).toBeGreaterThan(0);
  });
  it("describes the media elements without promising a particular installed page", () => {
    const guide = describeMessageUiComponents([]);
    expect(guide).toContain('<promi:html file="/absolute/path.html"');
    expect(guide).toContain("do not assume a named page is installed");
    expect(guide).toContain("read promi://ui.md");
    expect(guide).toContain("<promi:images layout=\"grid\"");
    expect(guide).toContain("web URLs are not allowed");
  });
});
