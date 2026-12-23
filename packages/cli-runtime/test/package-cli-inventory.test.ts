import { readFileSync } from "node:fs";
import { posix } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSync } from "vite";
import { expect, it } from "vitest";
// @ts-expect-error Plain Node packaging scripts have no declarations.
import { requiredAssets, requireAsset } from "../../../scripts/package-cli-assembly.mjs";
// @ts-expect-error Plain Node packaging scripts have no declarations.
import { bundledNames, helperNames } from "../../../scripts/package-cli-inventory.mjs";

const repo = fileURLToPath(new URL("../../../", import.meta.url));

it("ships local imports and re-exports of the CLI and browser launchers without executing them", () => {
  const required = new Set<string>(requiredAssets);
  const bundled = new Set<string>(bundledNames.map((name: string) => `apps/desktop/scripts/${name}.mjs`));
  for (const path of ["packages/cli-runtime/cli.mjs", "apps/desktop/scripts/dev-browser.mjs", ...bundled]) {
    expect(required.has(path), path).toBe(true);
  }
  for (const path of required) {
    if (!path.endsWith(".mjs") || path.startsWith("packages/core/dist/")) continue;
    const file = requireAsset(repo, path);
    if (bundled.has(path)) continue; // Vite resolves source-only inputs for these entries.
    const parsed = parseSync(file, readFileSync(file, "utf8"));
    expect(parsed.errors, path).toEqual([]);
    const dependencies = [
      ...parsed.module.staticImports.map(item => item.moduleRequest.value),
      ...parsed.module.staticExports.flatMap(item => item.entries.map(entry => entry.moduleRequest?.value)),
    ];
    for (const specifier of dependencies) {
      if (!specifier?.startsWith(".")) continue;
      expect(required.has(posix.join(posix.dirname(path), specifier)), `${path} imports ${specifier}`).toBe(true);
    }
  }
});

it("limits direct probe imports to packaged helpers, not the browser entry or recovery page", () => {
  expect(helperNames).toContain("tailscale-whois");
  expect(helperNames).not.toContain("dev-browser");
  expect(helperNames).not.toContain("supervisor-page");
  for (const helper of helperNames) expect(requiredAssets).toContain(`apps/desktop/scripts/${helper}.mjs`);
});
