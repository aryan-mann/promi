import { runtimeNameSchema } from "@promi/protocol";
import ts from "promi-typescript";

import { runtimeLibraries } from "./libraries.js";

const libraries = new Set<string>(runtimeLibraries);
const optionalUi = new Map([
  ["Markdown", "@promi/ui/markdown"], ["WorldMap", "@promi/ui/maps"],
  ["DataTable", "@promi/ui/table"], ["SortableList", "@promi/ui/sortable"],
]);
const componentPrefix = "@promi/components/";
const maxComponents = 32;
const maxSourceLength = 1_000_000;

function location(file: ts.SourceFile, position: number) {
  const { line, character } = file.getLineAndCharacterOfPosition(position);
  return `${file.fileName}:${line + 1}:${character + 1}`;
}

// Check even imports erased by TypeScript. Only an admitted basename can reach the reader.
function inspect(file: ts.SourceFile) {
  const components = new Map<string, boolean>();
  const dependencies = new Set<string>();
  function fail(node: ts.Node, message: string): never {
    throw new Error(`${location(file, node.getStart(file))}: ${message}`);
  }
  function checkModule(node: ts.Node, typeOnly: boolean, needsDefault = false) {
    if (!ts.isStringLiteral(node)) fail(node, "Use a static string module name.");
    const id = node.text;
    if (libraries.has(id)) {
      if (!typeOnly) dependencies.add(id);
      return;
    }
    if (id.startsWith(componentPrefix)) {
      const name = id.slice(componentPrefix.length);
      if (!runtimeNameSchema.safeParse(name).success) {
        fail(node, "Use @promi/components/Name with one component name, no path or extension.");
      }
      if (!typeOnly) components.set(name, needsDefault || !!components.get(name));
      return;
    }
    fail(node, `Unsupported module ${JSON.stringify(id.slice(0, 120))}. Use ${[...libraries].join(", ")} or ${componentPrefix}Name.`);
  }
  if (file.text.startsWith("#!")) throw new Error(`${file.fileName}: Remove the shebang from this app module.`);
  for (const comment of ts.getLeadingCommentRanges(file.text, 0) ?? []) {
    if (/@jsx(?:ImportSource|Runtime|Frag)?\b/iu.test(file.text.slice(comment.pos, comment.end))) {
      throw new Error(`${location(file, comment.pos)}: Remove JSX pragmas; apps use React's automatic JSX runtime.`);
    }
  }
  function visit(node: ts.Node, topLevel: boolean) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      const clause = ts.isImportDeclaration(node) ? node.importClause : node;
      const bindings = clause && (ts.isImportClause(clause) ? clause.namedBindings : clause.exportClause);
      const items = bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings)) ? bindings.elements : [];
      const directDefault = !!(clause && ts.isImportClause(clause) && clause.name);
      const names = items.filter(item => !item.isTypeOnly).map(item => (item.propertyName ?? item.name).text);
      const typeOnly = !!clause?.isTypeOnly || (!directDefault && items.length > 0 && !names.length);
      const needsDefault = directDefault || names.includes("default");
      checkModule(node.moduleSpecifier, typeOnly, needsDefault);
      if (!typeOnly && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text === "@promi/ui") {
        const star = ts.isExportDeclaration(node) ? !bindings || ts.isNamespaceExport(bindings)
          : bindings && ts.isNamespaceImport(bindings);
        for (const [name, id] of optionalUi) {
          if (star || needsDefault || names.includes(name)) dependencies.add(id);
        }
      }
    }
    if (ts.isImportTypeNode(node)) {
      if (!ts.isLiteralTypeNode(node.argument)) fail(node, "Use a static import type.");
      checkModule(node.argument.literal, true);
    }
    if (node.kind === ts.SyntaxKind.ImportKeyword || (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword)) {
      fail(node, "Dynamic import() and import.meta are unavailable. Use a static import at the top of the file.");
    }
    if (ts.isImportEqualsDeclaration(node) || (ts.isExportAssignment(node) && node.isExportEquals)) {
      fail(node, "Use ES imports and exports, not CommonJS assignments.");
    }
    if (ts.isIdentifier(node) && (node.text === "require" || node.text === "exports")) {
      const parent = node.parent;
      const property = (ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent)) && parent.name === node;
      if (!property) fail(node, "Use ES imports and exports, not CommonJS require or exports.");
    }
    if (topLevel && (ts.isAwaitExpression(node) || (ts.isForOfStatement(node) && node.awaitModifier))) {
      fail(node, "Move top-level await into an async function.");
    }
    if (topLevel && ts.isReturnStatement(node)) fail(node, "Return JSX inside a component, not at file scope.");
    ts.forEachChild(node, child => visit(child, topLevel && !ts.isFunctionLike(node)));
  }
  visit(file, true);
  return { components, dependencies };
}

// Count value exports in the transformed tree, not type declarations, comments or
// CommonJS's `exports.default = void 0` placeholders. Re-exports use a getter.
function isDefaultExport(statement: ts.Statement) {
  if (!ts.isExpressionStatement(statement)) return false;
  const expr = statement.expression;
  if (ts.isBinaryExpression(expr) && ts.isPropertyAccessExpression(expr.left)
    && ts.isIdentifier(expr.left.expression) && expr.left.expression.text === "exports" && expr.left.name.text === "default") {
    let value = expr.right;
    while (ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.EqualsToken) value = value.right;
    return !ts.isVoidExpression(value);
  }
  if (ts.isCallExpression(expr) && ts.isPropertyAccessExpression(expr.expression) && expr.expression.name.text === "defineProperty") {
    const [target, key] = expr.arguments;
    return target && ts.isIdentifier(target) && target.text === "exports" && key && ts.isStringLiteral(key) && key.text === "default";
  }
  return false;
}

function transpile(source: string, fileName: string) {
  let original: ts.SourceFile | undefined;
  let defaults = 0;
  const result = ts.transpileModule(source, {
    fileName, reportDiagnostics: true,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true, removeComments: true, newLine: ts.NewLineKind.LineFeed,
    },
    transformers: {
      before: [() => file => { original = file; return file; }],
      after: [() => file => { defaults = file.statements.filter(isDefaultExport).length; return file; }],
    },
  });
  const error = result.diagnostics?.find(d => d.category === ts.DiagnosticCategory.Error);
  if (error) {
    const where = error.file ? location(error.file, error.start ?? 0) : fileName;
    throw new Error(`${where}: ${ts.flattenDiagnosticMessageText(error.messageText, "\n")}`);
  }
  if (!original) throw new Error(`${fileName}: Could not compile TSX.`);
  const graph = inspect(original);
  if (defaults > 1 || (fileName === "app.tsx" && !defaults)) {
    throw new Error(`${fileName}: Provide exactly one default export, e.g. export default function App() { return <div />; }`);
  }
  // The loader is embedded in an inline script. Keep literal HTML in strings from
  // opening an HTML comment or changing the script element's parsing state.
  const code = result.outputText.replace(/<(?=\/script\b|!--)/giu, "\\x3c");
  return { ...graph, code, hasDefault: defaults === 1 };
}

/** Emit a loader expression only. App code and the library resolver run exclusively in the frame. */
export function compileApp(source: string, readComponent: (name: string) => string, onModule?: (id: string) => void): string {
  const modules = new Map<string, ReturnType<typeof transpile>>();
  let length = 0;
  function add(id: string, fileName: string, text: string) {
    length += text.length;
    if (length > maxSourceLength) throw new Error(`Reduce app and component sources to ${maxSourceLength} characters total.`);
    const compiled = transpile(text, fileName);
    modules.set(id, compiled);
    for (const [name, needsDefault] of compiled.components) {
      const path = componentPrefix + name;
      if (!modules.has(path)) {
        if (modules.size > maxComponents) throw new Error(`Use at most ${maxComponents} components per app.`);
        add(path, `components/${name}.tsx`, readComponent(name));
      }
      if (needsDefault && !modules.get(path)?.hasDefault) {
        throw new Error(`${fileName}: ${path} has no default export. Use a named import or export a default component.`);
      }
    }
  }
  add("entry", "app.tsx", source);
  // Report static dependencies once, only after the whole graph passed validation.
  const dependencies = new Set<string>();
  for (const mod of modules.values()) for (const id of mod.dependencies) dependencies.add(id);
  for (const id of dependencies) onModule?.(id);
  const factories = [...modules].map(([id, { code }]) => `[${JSON.stringify(id)}, function(exports, require) {\n${code}\n}]`);
  // Automatic JSX can require these base modules without a source import.
  const resolvers = [...libraries]
    .filter(id => id === "react" || id === "react/jsx-runtime" || dependencies.has(id))
    .map(id => `["${id}", () => require("${id}")]`);
  return `(function(require) {
    "use strict";
    const React = require("react");
    const libraries = new Map([${resolvers.join(", ")}]);
    const factories = new Map([${factories.join(",\n")}]);
    const cache = new Map();
    function load(id) {
      if (libraries.has(id)) return libraries.get(id)();
      if (cache.has(id)) return cache.get(id);
      const factory = factories.get(id);
      if (!factory) throw new Error("Unknown app module: " + id);
      const exports = {};
      cache.set(id, exports);
      factory(exports, load);
      return exports;
    }
    return load("entry").default;
  })`;
}
