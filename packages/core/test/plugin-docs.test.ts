import { linkSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAppPaths } from "@promi/config";
import { afterEach, expect, it } from "vitest";
import { TrustedDirectories } from "../src/core/filesystem/trusted-directories.js";
import { readPluginDocumentation, resolveProductDocumentationPath } from "../src/core/prompts/product-docs.js";
import { readAgentPlugin } from "../src/core/system/plugins/manifest.js";
import { readCanvasFile, resolveCanvasEntry, writeCanvasFile } from "../src/features/canvas/files.js";

const roots: string[] = [];
afterEach(() => { for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true }); });
const base = "promi://plugin/example.test/";
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "promi-plugin-docs-")));
  roots.push(root);
  const folder = join(root, "manual"), index = join(folder, "index.md");
  mkdirSync(join(folder, "how-to"), { recursive: true });
  writeFileSync(join(folder, "how-to", "start.md"), "# Start");
  const load = (docs?: string) => {
    writeFileSync(join(root, "plugin.json"), JSON.stringify({
      $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: "example.test", extensions: { "com.promi": { docs } } }));
    const messages: string[] = [];
    const plugin = readAgentPlugin(root, "Fixture", message => messages.push(message));
    return { messages, plugin, lookup: (id: string) => id === plugin?.definition.id ? plugin.docsRoot : undefined };
  };
  return { root, folder, index, load };
}

it("publishes only an explicitly declared guide with a valid entry page", () => {
  const { folder, index, load } = fixture();
  expect(load().messages).toEqual([]);
  expect(load("manual").messages.join()).toMatch(/index.md/);
  for (const docs of [".", "../manual", "./manual/..", folder, "manual\\how-to", "manual//how-to"]) {
    const { plugin, messages } = load(docs);
    expect(plugin?.docsRoot).toBeUndefined();
    expect(messages.join()).toMatch(/invalid com.promi.docs/);
  }
  for (const data of ["  ", "\0", Buffer.from([255]), "x".repeat(48 * 1024 + 1)]) {
    writeFileSync(index, data);
    expect(load("manual").plugin?.docsRoot).toBeUndefined();
  }
  writeFileSync(index, "# Guide");
  expect(load().plugin?.docsRoot).toBeUndefined();
  const { lookup, messages } = load("./manual");
  expect(messages).toEqual([]);
  expect(readPluginDocumentation(base + "index.md", lookup)).toBe("# Guide");
  expect(readPluginDocumentation(base + "how-to/start.md", lookup)).toBe("# Start");
  rmSync(index);
  expect(() => readPluginDocumentation(base + "how-to/start.md", lookup)).toThrow();
});

it("rejects linked files and directory replacements, and never falls through to another namespace", () => {
  const { root, folder, index, load } = fixture();
  writeFileSync(index, "# Guide");
  const { lookup } = load("manual");
  expect(readPluginDocumentation(base + "index.md", lookup)).toBe("# Guide");
  const other = join(root, "sibling.md");
  writeFileSync(other, "private");
  symlinkSync(other, join(folder, "link.md"));
  linkSync(other, join(folder, "hard.md"));
  symlinkSync(root, join(folder, "outside"));
  for (const path of ["link.md", "hard.md", "outside/sibling.md", "../sibling.md", "%2e%2e/sibling.md", "index.md#x", "index.md?q", "index.html", "how-to//start.md", "how-to\\start.md"]) {
    expect(() => readPluginDocumentation(base + path, lookup)).toThrow();
  }
  expect(() => readPluginDocumentation("promi://plugin/other/index.md", lookup)).toThrow();
  expect(() => resolveProductDocumentationPath(base + "index.md")).toThrow();
  renameSync(folder, join(root, "original"));
  symlinkSync(join(root, "original"), folder);
  expect(() => readPluginDocumentation(base + "index.md", lookup)).toThrow();
  expect(load("manual").plugin?.docsRoot).toBeUndefined();
});

it("opens a virtual Canvas page without granting its physical path or a write", () => {
  const { root, index, load } = fixture();
  writeFileSync(index, "# Guide");
  const { lookup } = load("manual"), uri = base + "index.md";
  const policy = new TrustedDirectories(createAppPaths({ home: root, env: {} })).policy("docs", () => []);
  expect(resolveCanvasEntry(policy, uri, [], lookup)).toMatchObject({ kind: "file", path: uri });
  const result = readCanvasFile(policy, uri, [], lookup);
  expect(result).toMatchObject({ path: uri, content: "# Guide", writable: false, editable: false });
  expect(() => readCanvasFile(policy, index)).toThrow();
  expect(() => writeCanvasFile(policy, uri, "changed", result.revision)).toThrow(/read-only/);
});
