import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { nativeDistributionPlans } from "../native-distribution-build.js";
import { readAgentPlugin } from "../src/core/system/plugins/manifest.js";

const core = fileURLToPath(new URL("../", import.meta.url));
describe("reviewed native distribution manifest contracts", () => {
  for (const plan of nativeDistributionPlans(core)) {
    it(`preserves the actual resource/configuration/contribution schema for ${plan.root}`, () => {
      const diagnostics: string[] = [];
      const plugin = readAgentPlugin(plan.source, "Optional", message => diagnostics.push(message), { builtIn: true });
      expect(plugin, diagnostics.join("\n")).toBeDefined();
      expect(diagnostics).toEqual([]);
    });
  }
});
