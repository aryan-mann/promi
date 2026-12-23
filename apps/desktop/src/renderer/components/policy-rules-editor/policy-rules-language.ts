import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
  snippetCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { json } from "@codemirror/lang-json";
import {
  bracketMatching,
  ensureSyntaxTree,
  foldGutter,
  foldKeymap,
  HighlightStyle,
  indentOnInput,
  syntaxHighlighting,
  syntaxTree,
} from "@codemirror/language";
import { linter, lintGutter, lintKeymap, type Diagnostic } from "@codemirror/lint";
import type { EditorState, Extension, Text } from "@codemirror/state";
import { EditorView, hoverTooltip, keymap, lineNumbers, type Tooltip } from "@codemirror/view";
import type { SyntaxNode, Tree } from "@lezer/common";
import { tags } from "@lezer/highlight";
import {
  judgeToolPolicyRuleSchema,
  logicToolPolicyRuleSchema,
  TOOL_POLICY_OPERATORS,
  toolPolicyRulesJsonSchema,
  toolPolicyRulesSchema,
} from "@promi/protocol";

/**
 * JSON editing support for security policy rules: validation from the protocol's zod schemas, and
 * completion and hover docs from the JSON Schema generated from those same schemas.
 */

interface JsonSchema {
  type?: string;
  description?: string;
  enum?: unknown[];
  anyOf?: JsonSchema[];
  items?: JsonSchema;
  properties?: Record<string, JsonSchema>;
  required?: string[];
}

const ROOT_SCHEMA = toolPolicyRulesJsonSchema() as JsonSchema;
const VALUE_NODES = new Set(["Object", "Array", "String", "Number", "True", "False", "Null"]);

/** Short docs for JSON Logic operators that conditions may use. */
export const CONDITION_OPERATOR_DOCS: Readonly<Record<(typeof TOOL_POLICY_OPERATORS)[number], string>> = {
  var: "Read a value: tool, command, args or args.<field>.",
  missing: "The listed variables that are missing.",
  missing_some: "Missing variables, when fewer than the given number are present.",
  if: "If, then, else.",
  "==": "Equal, after converting types.",
  "===": "Exactly equal.",
  "!=": "Not equal, after converting types.",
  "!==": "Not exactly equal.",
  "!": "Not.",
  "!!": "Is truthy.",
  or: "True if any condition is true.",
  and: "True if every condition is true.",
  ">": "Greater than.",
  ">=": "Greater than or equal to.",
  "<": "Less than.",
  "<=": "Less than or equal to.",
  max: "The largest number.",
  min: "The smallest number.",
  "+": "Add.",
  "-": "Subtract.",
  "*": "Multiply.",
  "/": "Divide.",
  "%": "Remainder.",
  cat: "Join strings.",
  substr: "Part of a string.",
  in: "Whether a string contains text, or a list contains a value.",
  merge: "Combine lists.",
  regex: "Case-insensitive pattern match: { \"regex\": [value, \"pattern\"] }.",
};

const CONDITION_VARIABLES: readonly Completion[] = [
  { label: "\"command\"", detail: "Bash", info: "The Bash command, with line continuations joined and spaces collapsed." },
  { label: "\"tool\"", info: "The tool's name." },
  { label: "\"args.\"", info: "A field of the tool's inputs, such as args.path." },
];

const COMMON_TOOLS = ["bash", "write", "edit", "read", "*"];

function alternatives(schema: JsonSchema | undefined): JsonSchema[] {
  if (!schema) return [];
  return schema.anyOf ? schema.anyOf.flatMap(alternatives) : [schema];
}

function unquote(raw: string): string {
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === "string" ? value : raw;
  } catch {
    return raw.replace(/^"|"$/g, "");
  }
}

function propertyKey(property: SyntaxNode, doc: Text): string | undefined {
  const name = property.getChild("PropertyName");
  return name ? unquote(doc.sliceString(name.from, name.to)) : undefined;
}

function propertiesOf(object: SyntaxNode): SyntaxNode[] {
  return object.getChildren("Property");
}

function keysOf(object: SyntaxNode, doc: Text): string[] {
  return propertiesOf(object).map((property) => propertyKey(property, doc)).filter((key) => key !== undefined);
}

function valueOf(property: SyntaxNode): SyntaxNode | undefined {
  let value: SyntaxNode | undefined;
  for (let child = property.firstChild; child; child = child.nextSibling) {
    if (VALUE_NODES.has(child.name)) value = child;
  }
  return value;
}

function elementsOf(array: SyntaxNode): SyntaxNode[] {
  const elements: SyntaxNode[] = [];
  for (let child = array.firstChild; child; child = child.nextSibling) {
    if (VALUE_NODES.has(child.name)) elements.push(child);
  }
  return elements;
}

/** The schemas a value node may follow. Objects narrow unions by the keys they already have. */
function schemasFor(node: SyntaxNode, doc: Text): JsonSchema[] {
  const parent = node.parent;
  if (!parent || parent.name === "JsonText") return [ROOT_SCHEMA];
  if (parent.name === "Array") return schemasFor(parent, doc).flatMap((schema) => alternatives(schema.items));
  if (parent.name === "Property" && parent.parent) {
    const key = propertyKey(parent, doc);
    if (key === undefined) return [];
    return objectSchemas(parent.parent, doc).flatMap((schema) => alternatives(schema.properties?.[key]));
  }
  return [];
}

function objectSchemas(object: SyntaxNode, doc: Text): JsonSchema[] {
  const all = schemasFor(object, doc).filter((schema) => schema.properties);
  const keys = keysOf(object, doc);
  const fitting = all.filter((schema) => keys.every((key) => schema.properties?.[key]));
  return fitting.length ? fitting : all;
}

/** Whether a node is inside a rule's `when` condition. */
function inCondition(node: SyntaxNode, doc: Text): boolean {
  for (let current: SyntaxNode | null = node; current; current = current.parent) {
    if (current.name === "Property" && propertyKey(current, doc) === "when") return true;
  }
  return false;
}

function tree(state: EditorState): Tree {
  return ensureSyntaxTree(state, state.doc.length, 200) ?? syntaxTree(state);
}

function topValue(state: EditorState): SyntaxNode | undefined {
  const top = tree(state).topNode;
  for (let child = top.firstChild; child; child = child.nextSibling) {
    if (VALUE_NODES.has(child.name)) return child;
  }
  return undefined;
}

/** Find the node for a JSON path, or the deepest container that exists and the first missing key. */
function locate(root: SyntaxNode, path: readonly PropertyKey[], doc: Text): { node: SyntaxNode; property?: SyntaxNode; missing?: string } {
  let node = root;
  let property: SyntaxNode | undefined;
  for (const segment of path) {
    if (typeof segment === "number" && node.name === "Array") {
      const element = elementsOf(node)[segment];
      if (!element) return { node };
      node = element;
      property = undefined;
    } else if (typeof segment === "string" && node.name === "Object") {
      const match = propertiesOf(node).find((candidate) => propertyKey(candidate, doc) === segment);
      const value = match && valueOf(match);
      if (!match || !value) return { node, missing: segment };
      node = value;
      property = match;
    } else {
      return { node };
    }
  }
  return property ? { node, property } : { node };
}

interface ZodIssueLike {
  code: string;
  path: PropertyKey[];
  message: string;
  keys?: string[];
  values?: unknown[];
  minimum?: unknown;
  origin?: string;
}

function issueDiagnostics(root: SyntaxNode, prefix: readonly PropertyKey[], issue: ZodIssueLike, doc: Text): Diagnostic[] {
  const found = locate(root, [...prefix, ...issue.path], doc);
  if (issue.code === "unrecognized_keys" && found.node.name === "Object") {
    return (issue.keys ?? []).flatMap((key) => {
      const property = propertiesOf(found.node).find((candidate) => propertyKey(candidate, doc) === key);
      const name = property?.getChild("PropertyName");
      return name ? [{ from: name.from, to: name.to, severity: "error" as const, message: `"${key}" isn't a rule field.` }] : [];
    });
  }
  if (found.missing !== undefined) {
    return [{ from: found.node.from, to: found.node.from + 1, severity: "error", message: `Missing "${found.missing}".` }];
  }
  const message = issue.code === "invalid_value" && issue.values
    ? `Must be one of: ${issue.values.join(", ")}.`
    : issue.code === "too_small" && issue.origin === "string"
      ? "Can't be empty."
      : issue.code === "too_small" && issue.origin === "array"
        ? "Add at least one."
        : issue.message;
  return [{ from: found.node.from, to: found.node.to, severity: "error", message }];
}

/** Errors and warnings for the whole document. Exported for tests. */
export function policyRulesDiagnostics(state: EditorState): Diagnostic[] {
  const doc = state.doc;
  const text = doc.toString();
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "";
    const position = /position (\d+)/.exec(detail)?.[1];
    const from = Math.min(Number(position ?? doc.length), doc.length);
    const reason = detail.replace(/\s*(?:in JSON )?at position \d+.*$/s, "").replace(/^JSON\.parse: /, "");
    return [{
      from,
      to: Math.min(from + 1, doc.length),
      severity: "error",
      message: text.trim() ? `This isn't valid JSON${reason ? `: ${reason}` : ""}.` : "Rules are a JSON list: [ … ].",
    }];
  }
  const root = topValue(state);
  if (!root) return [];
  if (!Array.isArray(value)) {
    return [{ from: root.from, to: root.to, severity: "error", message: "Rules are a JSON list: [ … ]." }];
  }
  const diagnostics: Diagnostic[] = [];
  value.forEach((rule: unknown, index) => {
    const judged = Boolean(rule && typeof rule === "object" && "judge" in rule);
    const result = (judged ? judgeToolPolicyRuleSchema : logicToolPolicyRuleSchema).safeParse(rule);
    if (!result.success) {
      for (const issue of result.error.issues) diagnostics.push(...issueDiagnostics(root, [index], issue as ZodIssueLike, doc));
      return;
    }
    const parsed = result.data as { tools: string[]; when?: unknown };
    if (judged && parsed.when === undefined && parsed.tools.some((tool) => /^[*?]+$/.test(tool))) {
      const tools = locate(root, [index, "tools"], doc).node;
      diagnostics.push({
        from: tools.from,
        to: tools.to,
        severity: "warning",
        message: "This asks the judge about every tool call, adding about 0.2–0.3 seconds to each. Add a when condition to narrow it.",
      });
    }
  });
  const sorted = () => diagnostics.sort((left, right) => left.from - right.from || left.to - right.to);
  if (diagnostics.some((diagnostic) => diagnostic.severity === "error")) return sorted();
  const whole = toolPolicyRulesSchema.safeParse(value);
  if (!whole.success) {
    const ids = new Map<string, number>();
    value.forEach((rule: { id?: unknown }) => {
      if (typeof rule.id === "string") ids.set(rule.id, (ids.get(rule.id) ?? 0) + 1);
    });
    const duplicates = value.flatMap((rule: { id?: unknown }, index) =>
      typeof rule.id === "string" && (ids.get(rule.id) ?? 0) > 1 ? [locate(root, [index, "id"], doc).node] : []);
    const message = whole.error.issues[0]?.message ?? "These rules aren't valid.";
    if (duplicates.length) {
      for (const node of duplicates) diagnostics.push({ from: node.from, to: node.to, severity: "error", message });
    } else {
      diagnostics.push({ from: root.from, to: root.from + 1, severity: "error", message });
    }
  }
  return sorted();
}

function describeSchema(schema: JsonSchema): string {
  const parts = [schema.description ?? ""];
  if (schema.enum) parts.push(`One of: ${schema.enum.join(", ")}.`);
  return parts.filter(Boolean).join(" ");
}

function template(key: string, schema: JsonSchema | undefined, condition: boolean): string {
  const name = JSON.stringify(key);
  if (condition) return key === "var" ? `${name}: "\${command}"` : `${name}: [\${}]`;
  if (!schema || (!schema.type && !schema.anyOf)) return `${name}: {\${}}`;
  if (schema.enum) return `${name}: "\${${String(schema.enum[0])}}"`;
  switch (schema.type) {
    case "string": return `${name}: "\${}"`;
    case "array": return `${name}: [\${}]`;
    case "object": return `${name}: {\${}}`;
    case "boolean": return `${name}: \${true}`;
    default: return `${name}: \${}`;
  }
}

const RULE_TEMPLATES: readonly Completion[] = [
  snippetCompletion(
    '{\n  "id": "${rule-id}",\n  "tools": ["${bash}"],\n  "effect": "${ask}",\n  "when": { "regex": [{ "var": "command" }, "${pattern}"] }\n}',
    { label: "Condition rule", type: "class", detail: "allow, ask or deny", info: "Allow, ask or deny when a condition is true." },
  ),
  snippetCompletion(
    '{\n  "id": "${rule-id}",\n  "tools": ["${bash}"],\n  "judge": { "text": "${What the judge should look out for}" }\n}',
    { label: "Judge rule", type: "class", detail: "plain text", info: "Let the judge model decide from a plain-text description." },
  ),
];

const CONDITION_TEMPLATES: readonly Completion[] = [
  snippetCompletion('{ "regex": [{ "var": "${command}" }, "${pattern}"] }', { label: "regex", type: "function", info: CONDITION_OPERATOR_DOCS.regex }),
  snippetCompletion('{ "===": [{ "var": "${args.field}" }, "${value}"] }', { label: "===", type: "function", info: CONDITION_OPERATOR_DOCS["==="] }),
];

/** Completions for rule fields, allowed values, rule templates and condition operators. */
export function policyRulesCompletions(context: CompletionContext): CompletionResult | null {
  const { state, pos } = context;
  const doc = state.doc;
  const token = context.matchBefore(/"[^"\s,:{}[\]]*|[\w$.*?-]+/);
  const from = token?.from ?? pos;
  if (!token && !context.explicit) {
    const before = doc.sliceString(Math.max(0, pos - 1), pos);
    if (!/[[{,:\s]/.test(before)) return null;
  }
  // Include an already-typed closing quote in the replaced range.
  const closing = token?.text.startsWith("\"") && !token.text.endsWith("\"") || token?.text === "\""
    ? doc.sliceString(pos, pos + 1) === "\"" ? 1 : 0
    : 0;
  const to = pos + closing;
  const previous = doc.sliceString(Math.max(0, from - 200), from).trimEnd().slice(-1);
  let container: SyntaxNode | null = tree(state).resolveInner(from, -1);
  while (container && container.name !== "Object" && container.name !== "Array") container = container.parent;
  if (!container) {
    return previous === "" ? { from, to, options: [snippetCompletion("[\n  ${}\n]", { label: "[ ]", info: "A list of rules." })] } : null;
  }
  const condition = inCondition(container, doc);

  if (container.name === "Object" && (previous === "{" || previous === ",")) {
    if (condition) {
      return {
        from,
        to,
        options: TOOL_POLICY_OPERATORS.map((operator) => snippetCompletion(template(operator, undefined, true), {
          // Match against the quoted key so a typed opening quote still filters the list.
          label: JSON.stringify(operator), displayLabel: operator, type: "function", info: CONDITION_OPERATOR_DOCS[operator],
        })),
      };
    }
    const present = new Set(keysOf(container, doc));
    const options = new Map<string, Completion>();
    for (const schema of objectSchemas(container, doc)) {
      for (const [key, property] of Object.entries(schema.properties ?? {})) {
        if (present.has(key) || options.has(key)) continue;
        const required = schema.required?.includes(key) ?? false;
        options.set(key, snippetCompletion(template(key, property, false), {
          label: JSON.stringify(key),
          displayLabel: key,
          type: "property",
          detail: required ? "required" : "optional",
          info: describeSchema(property),
          boost: required ? 1 : 0,
        }));
      }
    }
    return options.size ? { from, to, options: [...options.values()] } : null;
  }

  if (container.name === "Object" && previous === ":") {
    const key = /"([^"\\]*)"\s*:\s*$/.exec(doc.sliceString(Math.max(0, from - 200), from))?.[1];
    if (key === undefined) return null;
    if (condition) {
      return key === "var" ? { from, to, options: [...CONDITION_VARIABLES] } : null;
    }
    const schemas = objectSchemas(container, doc).flatMap((schema) => alternatives(schema.properties?.[key]));
    const options = schemas.flatMap((schema): Completion[] =>
      schema.enum ? schema.enum.map((value) => ({ label: JSON.stringify(value), type: "enum", info: describeSchema(schema) }))
        : schema.type === "boolean" ? [{ label: "true", type: "keyword" }, { label: "false", type: "keyword" }]
          : []);
    return options.length ? { from, to, options } : null;
  }

  if (container.name === "Array" && (previous === "[" || previous === ",")) {
    if (condition) return { from, to, options: [...CONDITION_TEMPLATES, ...CONDITION_VARIABLES.map((variable) => ({ ...variable, label: `{ "var": ${variable.label} }` }))] };
    const parent = container.parent;
    if (!parent || parent.name === "JsonText") return { from, to, options: [...RULE_TEMPLATES] };
    if (parent.name === "Property" && propertyKey(parent, doc) === "tools") {
      return { from, to, options: COMMON_TOOLS.map((tool) => ({ label: JSON.stringify(tool), type: "constant" })) };
    }
  }
  return null;
}

/** Hover docs for rule fields and condition operators. Exported for tests. */
export function policyRulesHoverText(state: EditorState, pos: number, side: -1 | 1 = 1): { from: number; to: number; title: string; text: string } | undefined {
  const doc = state.doc;
  const node = tree(state).resolveInner(pos, side);
  if (node.name !== "PropertyName" || !node.parent?.parent) return undefined;
  const key = unquote(doc.sliceString(node.from, node.to));
  const object = node.parent.parent;
  if (inCondition(object, doc) && key !== "when") {
    const operator = CONDITION_OPERATOR_DOCS[key as keyof typeof CONDITION_OPERATOR_DOCS];
    return operator ? { from: node.from, to: node.to, title: key, text: operator } : undefined;
  }
  const schema = objectSchemas(object, doc).map((candidate) => candidate.properties?.[key]).find(Boolean);
  if (!schema) return undefined;
  return { from: node.from, to: node.to, title: key, text: describeSchema(schema) };
}

const policyRulesHover = hoverTooltip((view, pos, side): Tooltip | null => {
  const hover = policyRulesHoverText(view.state, pos, side);
  if (!hover?.text) return null;
  return {
    pos: hover.from,
    end: hover.to,
    above: true,
    create: () => {
      const dom = document.createElement("div");
      dom.className = "cm-policy-hover";
      const title = dom.appendChild(document.createElement("strong"));
      title.textContent = hover.title;
      const text = dom.appendChild(document.createElement("p"));
      text.textContent = hover.text;
      return { dom };
    },
  };
});

const policyRulesHighlightStyle = HighlightStyle.define([
  { tag: tags.propertyName, color: "var(--sh-sign)" },
  { tag: tags.string, color: "var(--sh-string)" },
  { tag: tags.number, color: "var(--sh-entity)" },
  { tag: [tags.bool, tags.null], color: "var(--sh-keyword)" },
  { tag: [tags.separator, tags.squareBracket, tags.brace], color: "var(--text-faint)" },
]);

const policyRulesTheme = EditorView.theme({
  "&": {
    maxHeight: "min(60vh, 560px)",
    backgroundColor: "transparent",
    color: "var(--text)",
    fontSize: "12.5px",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "var(--mono)", lineHeight: "1.55" },
  ".cm-content": { padding: "8px 0", caretColor: "var(--text)" },
  ".cm-gutters": { backgroundColor: "transparent", border: "none", color: "var(--text-faint)" },
  ".cm-activeLine, .cm-activeLineGutter": { backgroundColor: "transparent" },
  "&.cm-focused .cm-activeLine": { backgroundColor: "color-mix(in srgb, var(--text) 4%, transparent)" },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection": {
    backgroundColor: "color-mix(in srgb, var(--accent) 22%, transparent) !important",
  },
  ".cm-matchingBracket": { backgroundColor: "color-mix(in srgb, var(--accent) 18%, transparent)", outline: "none" },
  ".cm-tooltip": {
    overflow: "hidden",
    border: "1px solid var(--border)",
    borderRadius: "8px",
    backgroundColor: "var(--popover)",
    color: "var(--text)",
    boxShadow: "0 8px 24px rgb(0 0 0 / 14%)",
    fontFamily: "var(--font)",
  },
  ".cm-tooltip.cm-tooltip-autocomplete > ul": {
    maxHeight: "16em",
    padding: "4px",
    fontFamily: "var(--mono)",
    fontSize: "12px",
  },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li": { padding: "3px 8px", borderRadius: "5px", color: "var(--text)" },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]": {
    backgroundColor: "var(--accent-soft)",
    color: "var(--text)",
  },
  ".cm-completionMatchedText": { textDecoration: "none", fontWeight: "600" },
  ".cm-completionDetail": {
    marginLeft: "8px",
    color: "var(--text-faint)",
    fontFamily: "var(--font)",
    fontSize: "11px",
    fontStyle: "normal",
  },
  ".cm-tooltip.cm-completionInfo, .cm-policy-hover": {
    maxWidth: "320px",
    padding: "8px 10px",
    fontSize: "12px",
    lineHeight: "1.45",
  },
  ".cm-policy-hover strong": { fontFamily: "var(--mono)", fontSize: "12px" },
  ".cm-policy-hover p": { margin: "3px 0 0", color: "var(--text-dim)" },
  ".cm-diagnostic": { padding: "6px 10px", borderLeftWidth: "3px", fontSize: "12px" },
  ".cm-diagnostic-error": { borderLeftColor: "var(--danger)" },
  ".cm-diagnostic-warning": { borderLeftColor: "var(--warning)" },
});

/**
 * Pretty-print rules for editing: like JSON.stringify(value, null, 2), but short arrays and objects
 * stay on one line, so tools lists and simple conditions read naturally.
 */
export function formatPolicyRules(value: unknown): string {
  const inline = (item: unknown): string => {
    if (item === null || typeof item !== "object") return JSON.stringify(item);
    if (Array.isArray(item)) return `[${item.map(inline).join(", ")}]`;
    const entries = Object.entries(item);
    return entries.length ? `{ ${entries.map(([key, entry]) => `${JSON.stringify(key)}: ${inline(entry)}`).join(", ")} }` : "{}";
  };
  const format = (item: unknown, indent: string, top: boolean): string => {
    const short = inline(item);
    if (item === null || typeof item !== "object" || (!top && short.length + indent.length <= 72)) return short;
    const inner = `${indent}  `;
    if (Array.isArray(item)) {
      return item.length ? `[\n${item.map((entry) => `${inner}${format(entry, inner, false)}`).join(",\n")}\n${indent}]` : "[]";
    }
    const entries = Object.entries(item);
    return entries.length
      ? `{\n${entries.map(([key, entry]) => `${inner}${JSON.stringify(key)}: ${format(entry, inner, false)}`).join(",\n")}\n${indent}}`
      : "{}";
  };
  return format(value, "", true);
}

/** Everything the policy rules editor needs except read-only and change handling. */
export function policyRulesExtensions(): Extension {
  return [
    json(),
    syntaxHighlighting(policyRulesHighlightStyle),
    lineNumbers(),
    foldGutter(),
    lintGutter(),
    history(),
    indentOnInput(),
    bracketMatching(),
    closeBrackets(),
    autocompletion({ override: [policyRulesCompletions], icons: false }),
    linter((view) => policyRulesDiagnostics(view.state), { delay: 300 }),
    policyRulesHover,
    policyRulesTheme,
    keymap.of([
      ...closeBracketsKeymap,
      ...completionKeymap,
      ...lintKeymap,
      ...foldKeymap,
      ...historyKeymap,
      indentWithTab,
      ...defaultKeymap,
    ]),
  ];
}
