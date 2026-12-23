import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createAppPaths, requiredDirectories } from "@promi/config";
import { parseMessageUi } from "@promi/protocol";
import { discoverAgentPlugins } from "../src/core/system/plugins/manifest.js";
import { ProductConfigStore } from "../src/core/config/store.js";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const props = { type: "object", properties: {}, required: [], additionalProperties: false };
const card = { kind: "messageComponent", id: "card", description: "A card", contractVersion: 1, props, entry: "./com.promi/ui/card.xml" };
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "prom-message-plugins-")); roots.push(root);
  const discovery = join(root, "addons"); mkdirSync(discovery);
  const add = (name: string, contributions: unknown[], templates: Record<string, string> = { "card.xml": "<html:p>Card</html:p>" }, extra: Record<string, unknown> = {}) => {
    const path = join(discovery, name); mkdirSync(join(path, "com.promi", "ui"), { recursive: true });
    writeFileSync(join(path, "plugin.json"), JSON.stringify({
      $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name,
      extensions: { "com.promi": { defaultEnabled: true, contributions, ...extra } },
    }));
    for (const [file, content] of Object.entries(templates)) writeFileSync(join(path, "com.promi", "ui", file), content);
    return path;
  };
  const discover = () => {
    const diagnostics: string[] = [];
    const plugins = discoverAgentPlugins([discovery], { onDiagnostic: message => diagnostics.push(message) });
    return { plugins, diagnostics };
  };
  return { root, discovery, add, discover };
}

describe("declarative message plugin discovery", () => {
  it("keeps message components separate, binds values structurally and validates expanded identifiers/classes", () => {
    const f = fixture();
    f.add("reader", [{ ...card, props: { ...props, properties: { key: { type: "string" }, style: { type: "string" }, text: { type: "string" } }, required: ["key", "style", "text"] } }], {
      "card.xml": '<html:div id="{{key}}" class="{{style}}" title="{{text}}"><html:label for="{{key}}">{{text}}</html:label><html:input name="{{key}}" /></html:div>',
    });
    const { plugins, diagnostics } = f.discover();
    expect(diagnostics).toEqual([]);
    expect(plugins[0]?.contributions).toEqual([]);
    const components = plugins[0]!.messageComponents.map(({ component }) => component);
    expect(components[0]).toMatchObject({ name: "reader:card", generation: expect.stringMatching(/^[a-f0-9]{64}$/u) });
    const parse = (key: string, style: string, text = "&lt;html:p&gt;not markup&lt;/html:p&gt;") => parseMessageUi(`<promi:ui version="1" id="test"><reader:card key="${key}" style="${style}" text="${text}" /></promi:ui>`, components)[0]!;
    expect(parse("field", "p-3").errors).toEqual([]);
    expect(parse("bad name", "p-3").errors).toContain("Invalid local id");
    expect(parse("field", "arbitrary-css").errors).toContain("Unknown UI utility class");
    const document = parse("field", "p-3");
    const node = document.nodes[0]!;
    expect(node.kind === "element" && node.children[0]?.kind === "element" && node.children[0].children[0]).toMatchObject({ kind: "text", text: "<html:p>not markup</html:p>" });
  });

  it("requires a com.promi template, exact non-reserved namespace identity and strict scalar props", () => {
    const f = fixture();
    f.add("outside", [{ ...card, entry: "./ui/card.xml" }]);
    f.add("html", [card]); f.add("promi", [card]); f.add("1reader", [card]);
    f.add("bad-props", [{ ...card, props: { ...props, properties: { data: { type: "object" } } } }]);
    const { plugins, diagnostics } = f.discover();
    expect(plugins).toHaveLength(5);
    expect(plugins.every(plugin => plugin.messageComponents.length === 0)).toBe(true);
    expect(diagnostics).toHaveLength(5);
    expect(diagnostics.every(message => message.includes("ignores invalid"))).toBe(true);
  });

  it("rejects complete registries with cycles, unknown or cross-plugin dependencies and invalid slots", () => {
    const f = fixture();
    f.add("cycle", [card], { "card.xml": "<cycle:card />" });
    f.add("missing", [card], { "card.xml": "<missing:absent />" });
    f.add("cross", [card], { "card.xml": "<other:card />" });
    f.add("slot", [{ ...card, children: true }]);
    f.add("other", [card]);
    const { plugins, diagnostics } = f.discover();
    expect(plugins.filter(plugin => plugin.messageComponents.length).map(plugin => plugin.definition.id)).toEqual(["other"]);
    expect(diagnostics).toHaveLength(4);
    expect(diagnostics.every(message => message.includes("ignores its contributions"))).toBe(true);
  });

  it("shares duplicate ids with pages in both declaration orders", () => {
    const f = fixture();
    const page = { kind: "fileViewer", id: "card", title: "Page", entry: "./com.promi/ui/page.html", fileSuffixes: [".txt"] };
    f.add("page-first", [page, card], { "page.html": "<p>Page</p>", "card.xml": "<html:p>Card</html:p>" });
    f.add("message-first", [card, page], { "page.html": "<p>Page</p>", "card.xml": "<html:p>Card</html:p>" });
    const { plugins, diagnostics } = f.discover();
    expect(plugins.find(plugin => plugin.definition.id === "page-first")?.messageComponents).toEqual([]);
    expect(plugins.find(plugin => plugin.definition.id === "message-first")?.contributions).toEqual([]);
    expect(diagnostics).toHaveLength(2);
  });

  it("refuses parent traversal, symlink files/directories and oversized UTF-8 templates", () => {
    const f = fixture();
    f.add("traverse", [{ ...card, entry: "./com.promi/ui/../ui/card.xml" }]);
    const file = f.add("linked-file", [card]);
    rmSync(join(file, "com.promi", "ui", "card.xml"));
    writeFileSync(join(file, "target.xml"), "<html:p>target</html:p>");
    symlinkSync(join(file, "target.xml"), join(file, "com.promi", "ui", "card.xml"));
    const dir = f.add("linked-dir", [{ ...card, entry: "./com.promi/alias/card.xml" }]);
    symlinkSync(join(dir, "com.promi", "ui"), join(dir, "com.promi", "alias"));
    f.add("oversize", [card], { "card.xml": `<html:p>${"é".repeat(25_000)}</html:p>` });
    const { plugins, diagnostics } = f.discover();
    expect(plugins.every(plugin => plugin.messageComponents.length === 0)).toBe(true);
    expect(diagnostics).toHaveLength(4);
  });

  it("hashes validated contracts deterministically, including schema and template changes", () => {
    const f = fixture(); const path = f.add("reader", [card]);
    const generation = () => f.discover().plugins[0]!.messageComponents[0]!.component.generation;
    const original = generation(); expect(generation()).toBe(original);
    f.add("reader", [{ entry: card.entry, props: { additionalProperties: false, required: [], properties: {}, type: "object" }, contractVersion: 1, description: card.description, id: card.id, kind: card.kind }]);
    expect(generation()).toBe(original);
    f.add("reader", [{ ...card, props: { ...props, properties: { label: { type: "string", default: "note" } } } }]);
    const schemaChanged = generation(); expect(schemaChanged).not.toBe(original);
    writeFileSync(join(path, "com.promi", "ui", "card.xml"), "<html:p>Changed</html:p>");
    expect(generation()).not.toBe(schemaChanged);
  });
});

