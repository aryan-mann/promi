import { readdirSync, readFileSync } from "node:fs";
import { basename, join, posix, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSync, Visitor, type ESTree } from "vite";
import { expect, it } from "vitest";

const sourceRoot = fileURLToPath(new URL("../src/", import.meta.url));
const files = () => readdirSync(sourceRoot, { recursive: true, withFileTypes: true })
  .filter(entry => !entry.isDirectory())
  .map(entry => relative(sourceRoot, join(entry.parentPath, entry.name)).split(sep).join("/"))
  .sort();

// Bootstrap is the application composition root. The remaining exceptions are exact
// edges, so a new feature dependency in any of these files still needs explicit review.
const compositionRoot = "core/lifecycle/bootstrap.ts";
const allowedEdges = new Map<string, readonly string[]>([
  // Launcher ingress parses the desktop callback; platform composition wires automation owners.
  ["core/lifecycle/serve.ts", ["features/desktop/electron.js"]],
  ["core/lifecycle/platform-composition.ts", ["features/automations/manager.js", "features/automations/store.js"]],
  // Existing automation execution and input-validation boundaries.
  ["core/chats/service.ts", ["features/automations/input.js", "features/automations/manager.js"]],
  ["core/transport/routes/automations.ts", ["features/automations/input.js"]],
  // Product-tool adapters dispatch to their current product implementations.
  ["core/system/product-tools/bindings.ts", [
    "features/automations/input.js", "features/automations/manager.js", "features/review/diff.js",
  ]],
  ["core/system/product-tools/domain.ts", [
    "features/canvas/files.js", "features/review/diff.js", "features/review/export.js",
    "features/review/github-pull-request.js", "features/review/set.js", "features/review/store.js",
  ]],
  ["core/system/product-tools/root-call-authority.ts", ["features/automations/manager.js"]],
]);

function moduleSpecifiers(file: string): Set<string> {
  const parsed = parseSync(file, readFileSync(join(sourceRoot, file), "utf8"));
  expect(parsed.errors, `Could not parse ${file}`).toEqual([]);
  const specifiers = new Set<string>();
  const collect = (node: ESTree.Node | null | undefined) => {
    if (node?.type === "Literal" && typeof node.value === "string") specifiers.add(node.value);
    if (node?.type === "TemplateLiteral" && node.expressions.length === 0) {
      const value = node.quasis[0]?.value.cooked;
      if (typeof value === "string") specifiers.add(value);
    }
  };
  new Visitor({
    ImportDeclaration: node => collect(node.source),
    ExportNamedDeclaration: node => collect(node.source),
    ExportAllDeclaration: node => collect(node.source),
    ImportExpression: node => collect(node.source),
    TSImportType: node => collect(node.source),
    TSExternalModuleReference: node => collect(node.expression),
    CallExpression: node => {
      if (node.callee.type === "Identifier" && node.callee.name === "require") collect(node.arguments[0]);
    },
  }).visit(parsed.program);
  return specifiers;
}

it("keeps retired native- and promi- prefixes out of core source filenames", () => {
  expect(files().filter(file => /^(?:native|promi)-/u.test(basename(file)))).toEqual([]);
});

it("keeps core and host engines independent of feature implementations outside composition", () => {
  const violations: string[] = [];
  for (const file of files()) {
    if (!file.startsWith("core/") || file === compositionRoot || !/\.[cm]?[jt]sx?$/u.test(file)) continue;
    for (const specifier of moduleSpecifiers(file)) {
      if (!specifier.startsWith("./") && !specifier.startsWith("../")) continue;
      const target = posix.normalize(posix.join(posix.dirname(file), specifier.replace(/[?#].*$/u, "")));
      if ((target === "features" || target.startsWith("features/")) && !allowedEdges.get(file)?.includes(target)) {
        violations.push(`${file} -> ${target}`);
      }
    }
  }
  expect(violations.sort()).toEqual([]);
});
