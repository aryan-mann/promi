import { cpSync, existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const AGENT_PLUGIN_SCHEMA = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";
const CORE_NODE_MODULES = join(import.meta.dirname, "..", "node_modules");

/**
 * Write an Agent Plugin at `root/name` whose Pi package is a copy of `packageDirectory` under
 * `com.promi/package`, on by default. A scratch profile (`PROMI_PROFILE_HOME`) discovers plugins
 * placed directly in its root. The copy resolves dependencies (for example
 * `@earendil-works/pi-ai/utils/transcript`) from core's own node_modules, as it did in place.
 */
export function installFixturePlugin(
  root: string,
  name: string,
  packageDirectory: string,
  promi: Record<string, unknown> = {},
): string {
  const pluginRoot = join(root, name);
  const packageRoot = join(pluginRoot, "com.promi", "package");
  mkdirSync(packageRoot, { recursive: true });
  cpSync(packageDirectory, packageRoot, { recursive: true });
  const dependencies = join(packageRoot, "node_modules");
  if (!existsSync(dependencies)) symlinkSync(CORE_NODE_MODULES, dependencies, "dir");
  writeFileSync(join(pluginRoot, "plugin.json"), `${JSON.stringify({
    $schema: AGENT_PLUGIN_SCHEMA,
    name,
    description: `The ${name} test fixture.`,
    extensions: { "com.promi": { category: "Tests", defaultEnabled: true, package: "./com.promi/package", ...promi } },
  }, null, 2)}\n`);
  return packageRoot;
}
