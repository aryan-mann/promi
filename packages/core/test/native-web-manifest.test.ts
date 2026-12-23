// UNRUN. Complements, never replaces, parent's native-application-manifests.test.ts.
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { readAgentPlugin } from "../src/core/system/plugins/manifest.js";
it("reads the full-web distribution descriptor with ZERO actual metadata diagnostics", () => {
  const diagnostics: string[] = [];
  const plugin = readAgentPlugin(fileURLToPath(new URL("../../built-in-plugins/pi-web-search", import.meta.url)), "Optional", message => diagnostics.push(message), { builtIn: true });
  expect(plugin).toBeDefined(); expect(diagnostics).toEqual([]);
  expect(plugin?.definition.id).toBe("pi-web-search");
  expect(plugin?.definition.configuration?.schema.properties.model?.description).toContain("each chat's own model");
});
