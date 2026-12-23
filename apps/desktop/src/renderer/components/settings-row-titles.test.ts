import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Settings rows sit on a 3/7 grid, so their names must stay short: three words at most.
const MAX_WORDS = 3;
const components = fileURLToPath(new URL(".", import.meta.url));
const repo = fileURLToPath(new URL("../../../../../", import.meta.url));

const words = (title: string) => title.trim().split(/\s+/u).length;

function files(root: string, match: (name: string) => boolean): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && match(entry.name) && !entry.parentPath.includes("node_modules") && !entry.parentPath.includes("/dist"))
    .map((entry) => join(entry.parentPath, entry.name));
}

describe("settings row titles", () => {
  it("keeps literal SettingsRow titles to three words", () => {
    const long: string[] = [];
    for (const file of files(components, (name) => name.endsWith(".tsx") && !name.includes(".test."))) {
      for (const match of readFileSync(file, "utf8").matchAll(/<SettingsRow\b[^>]*?\btitle="([^"]+)"/gsu)) {
        if (words(match[1]!) > MAX_WORDS) long.push(`${file.slice(components.length)}: ${match[1]}`);
      }
    }
    expect(long).toEqual([]);
  });

  it("keeps built-in plugin setting titles to three words", () => {
    const long: string[] = [];
    const manifests = files(join(repo, "packages"), (name) => name === "plugin.json");
    expect(manifests.length).toBeGreaterThan(0);
    for (const file of manifests) {
      const manifest = JSON.parse(readFileSync(file, "utf8")) as { extensions?: Record<string, { configuration?: { schema?: { properties?: Record<string, { title?: string }> } } }> };
      for (const [id, property] of Object.entries(manifest.extensions?.["com.promi"]?.configuration?.schema?.properties ?? {})) {
        if (property.title && words(property.title) > MAX_WORDS) long.push(`${file.slice(repo.length)} ${id}: ${property.title}`);
      }
    }
    expect(long).toEqual([]);
  });
});
