import { MESSAGE_UI_LIMITS as LIMIT, MESSAGE_UI_TITLE_MAX_LENGTH, messageComponentSchema, type MessageComponent, type MessageUiDocument, type MessageUiElement, type MessageUiField, type MessageUiNode, type MessageUiProp } from "./message-ui.js";

/** Renderer must map these names to compiled native elements, never insert raw markup. */
const common = ["class", "title", "id", "aria-label"];
const definitions: Record<string, readonly string[]> = Object.create(null);
for (const name of "div span section article header footer main nav aside h1 h2 h3 h4 h5 h6 p strong em b i small code pre blockquote ul ol li dl dt dd table caption thead tbody tfoot tr th td br hr details summary".split(" ")) definitions[`html:${name}`] = common;
definitions["html:details"] = [...common, "open"];
for (const name of ["th", "td"]) definitions[`html:${name}`] = [...common, "colspan", "rowspan"];
definitions["html:label"] = [...common, "for"];
definitions["html:input"] = [...common, "name", "type", "value", "checked", "required", "disabled", "placeholder", "min", "max", "maxlength"];
definitions["html:textarea"] = [...common, "name", "value", "required", "disabled", "placeholder", "maxlength", "rows"];
definitions["html:select"] = [...common, "name", "value", "required", "disabled"];
definitions["html:option"] = [...common, "value", "disabled", "selected"];
definitions["html:button"] = [...common, "type", "disabled"];
definitions["promi:submit"] = ["label", "disabled", "class"];
// Host-loaded media. Paths are absolute local files; core still checks them against the chat's
// trusted folders when the renderer loads them, and HTML runs in a sandboxed, network-free frame.
definitions["promi:html"] = ["file", "title", "height"];
definitions["promi:images"] = ["layout", "title"];
definitions["promi:image"] = ["src", "alt", "caption"];
export const MESSAGE_UI_ELEMENTS: Readonly<Record<string, readonly string[]>> = Object.freeze(Object.fromEntries(Object.entries(definitions).map(([k, v]) => [k, Object.freeze([...v])])));
export const MESSAGE_UI_CLASSES: readonly string[] = Object.freeze([
  "flex", "inline-flex", "flex-col", "flex-row", "flex-wrap", "grid", "grid-cols-1", "grid-cols-2", "grid-cols-3", "items-start", "items-center", "items-end", "justify-start", "justify-center", "justify-between", "justify-end", "w-full", "min-w-0", "flex-1", "rounded", "rounded-sm", "rounded-md", "rounded-lg", "border", "border-t", "border-b", "text-muted", "text-sm", "text-base", "text-lg", "text-xl", "text-left", "text-center", "text-right", "font-normal", "font-medium", "font-bold", "font-mono", "bg-muted", "break-words", "whitespace-pre-wrap",
  ...["gap", "p", "px", "py", "pt", "pb", "pl", "pr", "m", "mx", "my", "mt", "mb"].flatMap(prefix => Array.from({ length: 6 }, (_, i) => `${prefix}-${i + 1}`)),
]);
const classes = new Set(MESSAGE_UI_CLASSES);
const identifier = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/u;
const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u;
const own = (object: object, key: string) => Object.hasOwn(object, key);
function fail(message: string): never { throw new Error(message); }
const bytes = (text: string) => new TextEncoder().encode(text).length;
interface Text { kind: "text"; offset: number; text: string }
interface Element { kind: "element"; offset: number; name: string; attributes: Record<string, string>; children: Tree[]; complete: boolean }
type Tree = Text | Element;
interface Parsed { nodes: Tree[]; complete: boolean }
function decode(text: string): string {
  if (/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[\da-fA-F]+;)/u.test(text)) fail("Unknown or unfinished entity");
  return text.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-fA-F]+);/gu, (_, entity: string) => {
    const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
    if (own(named, entity)) return named[entity]!;
    const code = entity.startsWith("#x") ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    if (!(code === 9 || code === 10 || code === 13 || (code >= 32 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) && code !== 0xfffe && code !== 0xffff))) fail("Invalid character entity");
    return String.fromCodePoint(code);
  });
}
/** Small non-DOM tokenizer. No declarations, comments, processing instructions or implicit closing. */
function tree(source: string, streaming: boolean): Parsed {
  if (bytes(source) > LIMIT.bytes) fail("UI byte limit exceeded");
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(source)) fail("Invalid control character");
  const nodes: Tree[] = []; const stack: Element[] = []; let at = 0; let count = 0;
  const add = (node: Tree) => { if (++count > LIMIT.nodes) fail("UI node limit exceeded"); (stack.at(-1)?.children ?? nodes).push(node); };
  while (at < source.length) {
    const start = at;
    if (source[at] !== "<") {
      const next = source.indexOf("<", at); at = next < 0 ? source.length : next;
      let text = source.slice(start, at);
      if (streaming && at === source.length && /&[^;]*$/u.test(text)) text = text.slice(0, text.lastIndexOf("&"));
      if (text) add({ kind: "text", offset: start, text: decode(text) });
      continue;
    }
    if (source.startsWith("<!", at) || source.startsWith("<?", at)) fail("Declarations and processing instructions forbidden");
    let quote = ""; let end = at + 1;
    for (; end < source.length; end++) {
      const char = source[end]!;
      if (quote) { if (char === quote) quote = ""; }
      else if (char === '"' || char === "'") quote = char;
      else if (char === ">") break;
    }
    if (end === source.length) { if (streaming) return { nodes, complete: false }; fail("Incomplete tag"); }
    const token = source.slice(at + 1, end); at = end + 1;
    if (token.startsWith("/")) {
      const close = /^\/([a-z][a-z0-9.-]*:[a-z][a-z0-9._-]*)\s*$/u.exec(token);
      if (!close || stack.at(-1)?.name !== close[1]) fail("Mismatched closing tag");
      stack.pop()!.complete = true; continue;
    }
    const opening = /^([a-z][a-z0-9.-]*:[a-z][a-z0-9._-]*)(?=\s|\/|$)/u.exec(token);
    if (!opening) fail("Namespaced element required");
    const name = opening[1]!; let rest = token.slice(opening[0].length); const attributes: Record<string, string> = Object.create(null);
    let selfClosing = false;
    while (rest.length) {
      if (/^\s*\/\s*$/u.test(rest)) { selfClosing = true; rest = ""; break; }
      if (/^\s*$/u.test(rest)) break;
      const attribute = /^\s+([A-Za-z][A-Za-z0-9_.-]*)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/u.exec(rest);
      if (!attribute) fail("Attributes require quoted primitive values");
      const key = attribute[1]!; if (own(attributes, key)) fail("Duplicate attribute");
      const value = decode(attribute[2] ?? attribute[3] ?? "");
      if (value.length > LIMIT.value) fail("Attribute value limit exceeded");
      attributes[key] = value;
      if (Object.keys(attributes).length > LIMIT.attributes) fail("Attribute limit exceeded");
      rest = rest.slice(attribute[0].length);
    }
    const node: Element = { kind: "element", offset: start, name, attributes, children: [], complete: selfClosing };
    add(node);
    if (stack.length + 1 > LIMIT.depth) fail("UI depth limit exceeded");
    if (!selfClosing) stack.push(node);
  }
  if (stack.length && !streaming) fail("Unclosed element");
  return { nodes, complete: stack.length === 0 };
}
const bindings = (text: string): string[] => {
  const result = [...text.matchAll(/\{\{([A-Za-z][A-Za-z0-9_.-]{0,63})\}\}/gu)].map(match => match[1]!);
  if (/\{\{|\}\}/u.test(text.replace(/\{\{([A-Za-z][A-Za-z0-9_.-]{0,63})\}\}/gu, ""))) fail("Invalid binding syntax");
  return result;
};
const bindingAttributes = new Set(["id", "name", "for", "class", "title", "aria-label", "value", "placeholder", "label", "min", "max", "maxlength", "rows", "checked", "required", "disabled", "selected", "open"]);
function attributes(node: Element, template = false): void {
  const allowed = MESSAGE_UI_ELEMENTS[node.name]; if (!allowed) fail(`Unknown element ${node.name}`);
  for (const [key, value] of Object.entries(node.attributes)) {
    if (value.length > LIMIT.value) fail("Attribute value limit exceeded");
    if (!allowed.includes(key)) fail(`Forbidden attribute ${key} on ${node.name}`);
    if (template && bindings(value).length) { if (!bindingAttributes.has(key)) fail(`Binding forbidden in ${key}`); continue; }
    if (key === "class" && value.split(/\s+/u).filter(Boolean).some(item => !classes.has(item))) fail("Unknown UI utility class");
    if (["id", "name", "for"].includes(key) && !identifier.test(value)) fail(`Invalid local ${key}`);
    if (["disabled", "required", "checked", "selected", "open"].includes(key) && !["true", "false"].includes(value)) fail(`Invalid boolean ${key}`);
    if (["min", "max"].includes(key) && (!numeric.test(value) || !Number.isFinite(Number(value)))) fail(`Invalid numeric ${key}`);
    if (["rows", "colspan", "rowspan", "maxlength"].includes(key) && (!/^\d+$/u.test(value) || Number(value) < 1 || Number(value) > (key === "maxlength" ? LIMIT.value : 100))) fail(`Invalid bound ${key}`);
    if (key === "fields") { const names = value.split(",").map(item => item.trim()); if (!names.length || names.some(item => !identifier.test(item)) || new Set(names).size !== names.length) fail("Invalid submit fields"); }
  }
  if (node.name === "html:input" && !["text", "number", "checkbox"].includes(node.attributes.type ?? "text")) fail("Unsupported input type");
  if (node.name === "html:button" && node.attributes.type !== "button") fail("Plain buttons require type=button");
  if (template) return;
  if (node.name === "promi:html") {
    if (!(localPath(node.attributes.file) || bundledPage(node.attributes.file)) || !/\.html?$/iu.test(node.attributes.file!)) fail("promi:html needs an absolute .html file path or a promi:// page");
    if (node.attributes.title !== undefined && (!node.attributes.title.trim() || node.attributes.title.length > MESSAGE_UI_TITLE_MAX_LENGTH)) fail("Invalid promi:html title");
    const height = node.attributes.height;
    if (height !== undefined && (!/^\d+$/u.test(height) || Number(height) < 80 || Number(height) > 900)) fail("promi:html height must be 80 to 900");
  }
  if (node.name === "promi:images") {
    if ((node.attributes.layout ?? "grid") !== "grid") fail("Unsupported promi:images layout");
    if (node.attributes.title !== undefined && (!node.attributes.title.trim() || node.attributes.title.length > MESSAGE_UI_TITLE_MAX_LENGTH)) fail("Invalid promi:images title");
  }
  if (node.name === "promi:image") {
    if (!localPath(node.attributes.src)) fail("promi:image needs an absolute local file path");
    if (!node.attributes.alt?.trim()) fail("promi:image needs alt text");
  }
}
/** Absolute local paths only: no URLs, so loading media can never send data to another server. */
const localPath = (value: string | undefined): boolean => !!value && value.length <= 4_096 && value.startsWith("/") && !value.startsWith("//") && !value.includes("\0");
/** A reference to an HTML page in the read-only docs; core checks that the page exists. */
const bundledPage = (value: string | undefined): boolean => !!value && /^promi:\/\/[a-z0-9][a-z0-9._/-]{0,255}\.html$/u.test(value);
const leaf = new Set(["html:input", "html:br", "html:hr", "promi:submit", "promi:html", "promi:image"]);
const childrenAllowed: Readonly<Record<string, readonly string[]>> = {
  "html:table": ["html:caption", "html:thead", "html:tbody", "html:tfoot", "html:tr"],
  "html:thead": ["html:tr"], "html:tbody": ["html:tr"], "html:tfoot": ["html:tr"], "html:tr": ["html:td", "html:th"],
  "html:select": ["html:option"], "promi:images": ["promi:image"], "html:ul": ["html:li"], "html:ol": ["html:li"], "html:dl": ["html:dt", "html:dd"],
};
const parentsAllowed: Readonly<Record<string, readonly string[]>> = {
  "html:caption": ["html:table"], "html:thead": ["html:table"], "html:tbody": ["html:table"], "html:tfoot": ["html:table"], "html:tr": ["html:table", "html:thead", "html:tbody", "html:tfoot"], "html:td": ["html:tr"], "html:th": ["html:tr"], "html:option": ["html:select"], "html:li": ["html:ul", "html:ol"], "html:dt": ["html:dl"], "html:dd": ["html:dl"], "html:summary": ["html:details"],
};
function structure(nodes: readonly MessageUiNode[], parent = "", ancestors: readonly string[] = []): void {
  for (const node of nodes) {
    if (node.kind === "text") { if (leaf.has(parent) || node.text.trim() && own(childrenAllowed, parent)) fail(`Text forbidden inside ${parent}`); continue; }
    if (leaf.has(parent) || (["html:option", "html:textarea"].includes(parent))) fail(`Children forbidden inside ${parent}`);
    if (childrenAllowed[parent] && !childrenAllowed[parent]!.includes(node.name)) fail(`Invalid child of ${parent}`);
    if (parentsAllowed[node.name] && !parentsAllowed[node.name]!.includes(parent)) fail(`Invalid parent of ${node.name}`);
    if (["html:button", "promi:submit", "html:input", "html:select", "html:textarea", "html:label"].includes(node.name) && ancestors.includes("html:button")) fail("Interactive descendant of button");
    if (node.name === "html:label" && ancestors.includes("html:label")) fail("Nested label");
    if (["html:p", "html:span", "html:strong", "html:em", "html:b", "html:i", "html:small", "html:code", "html:h1", "html:h2", "html:h3", "html:h4", "html:h5", "html:h6"].includes(parent) && !["html:span", "html:strong", "html:em", "html:b", "html:i", "html:small", "html:code", "html:br", "html:label", "html:input", "html:select", "html:textarea", "html:button", "promi:submit"].includes(node.name)) fail("Block element inside phrasing content");
    structure(node.children, node.name, [...ancestors, node.name]);
  }
}
interface Prepared { component: MessageComponent; nodes: Tree[] }
interface ExpansionContext {
  registry: Map<string, Prepared>;
  props: Readonly<Record<string, string | number | boolean>>;
  children: readonly MessageUiNode[];
  path: string;
  budget: { count: number; bytes?: number };
  depth: number;
  mode: "source" | "template" | "symbolic";
}
const compiled = new WeakMap<readonly MessageComponent[], Map<string, Prepared>>();
const deepFrozen = (value: unknown): boolean => value === null || typeof value !== "object" || (Object.isFrozen(value) && Object.values(value).every(deepFrozen));
function prepare(components: readonly MessageComponent[]): Map<string, Prepared> {
  const cached = compiled.get(components);
  if (cached) return cached;
  if (components.length > 200) fail("Component limit exceeded");
  const registry = new Map<string, Prepared>();
  for (const input of components) {
    const component = messageComponentSchema.parse(input);
    if (registry.has(component.name)) fail("Duplicate component");
    registry.set(component.name, { component, nodes: tree(component.template, false).nodes });
  }
  const visited = new Set<string>(); const active = new Set<string>();
  const check = (name: string) => {
    if (active.has(name)) fail("Component cycle"); if (visited.has(name)) return;
    const entry = registry.get(name)!; active.add(name); let slots = 0;
    const bind = (text: string) => { for (const prop of bindings(text)) if (!own(entry.component.props.properties, prop)) fail(`Undeclared binding ${prop}`); };
    const visit = (nodes: Tree[], parent = "") => {
      for (const node of nodes) {
        if (node.kind === "text") { bind(node.text); continue; }
        if (node.name === "promi:children") {
          if (leaf.has(parent) || parent === "html:option" || parent === "html:textarea") fail("Children slot in a leaf element");
          slots++; if (Object.keys(node.attributes).length || node.children.length || !node.complete) fail("Children slot must be empty");
        } else if (own(MESSAGE_UI_ELEMENTS, node.name)) {
          attributes(node, true); for (const value of Object.values(node.attributes)) bind(value);
        } else {
          const target = registry.get(node.name); if (!target) fail(`Unknown component ${node.name}`);
          if (node.name.split(":")[0] !== name.split(":")[0]) fail("Cross-plugin component reference");
          check(node.name);
          for (const [key, value] of Object.entries(node.attributes)) {
            if (!own(target.component.props.properties, key)) fail(`Unknown prop ${key}`);
            bind(value);
            if (!bindings(value).length) scalar(value, target.component.props.properties[key]!);
            else {
              const exact = /^\{\{([^{}]+)\}\}$/u.exec(value);
              if (target.component.props.properties[key]!.type !== "string" && (!exact || entry.component.props.properties[exact[1]!]!.type !== target.component.props.properties[key]!.type)) fail("Incompatible scalar binding");
            }
          }
          for (const key of target.component.props.required) if (!own(node.attributes, key) && target.component.props.properties[key]!.default === undefined) fail(`Missing prop ${key}`);
          if (!target.component.children && node.children.some(child => child.kind === "element" || child.text.trim())) fail("Component does not accept children");
        }
        visit(node.children, node.name);
      }
    };
    visit(entry.nodes);
    if (slots !== (entry.component.children ? 1 : 0)) fail("Component must declare exactly its permitted children slot");
    active.delete(name); visited.add(name);
  };
  for (const name of registry.keys()) check(name);
  // Prove native nesting with symbolic bindings. Values are checked again after real expansion.
  for (const entry of registry.values()) {
    const budget = { count: 0 };
    const nodes = expand(entry.nodes, { registry, props: {}, children: [], path: `template:${entry.component.name}`, budget, depth: 0, mode: "symbolic" });
    structure(nodes);
  }
  if (deepFrozen(components)) compiled.set(components, registry);
  return registry;
}
function scalar(value: string, prop: MessageUiProp): string | number | boolean {
  let result: string | number | boolean = value;
  if (prop.type === "boolean") { if (value !== "true" && value !== "false") fail("Invalid boolean prop"); result = value === "true"; }
  if (prop.type === "number") { if (!numeric.test(value) || !Number.isFinite(Number(value))) fail("Invalid numeric prop"); result = Number(value); }
  if (typeof result === "string" && result.length > (prop.maxLength ?? LIMIT.value)) fail("Prop length exceeded");
  if (typeof result === "number" && (result < (prop.minimum ?? -Infinity) || result > (prop.maximum ?? Infinity))) fail("Prop outside bounds");
  if (prop.enum && !prop.enum.includes(result)) fail("Prop outside enum");
  return result;
}
function interpolate(text: string, props: Readonly<Record<string, string | number | boolean>>, symbolic: boolean): string {
  if (symbolic) return text;
  bindings(text);
  let length = 0; let last = 0;
  const result = text.replace(/\{\{([^{}]+)\}\}/gu, (binding: string, key: string, at: number) => {
    if (!own(props, key)) fail(`Missing bound prop ${key}`);
    const value = String(props[key]);
    length += at - last + value.length; last = at + binding.length;
    // Stop before a tiny template can allocate a huge repeated scalar string.
    if (length > LIMIT.value) fail("Bound value limit exceeded");
    return value;
  });
  if (length + text.length - last > LIMIT.value) fail("Bound value limit exceeded");
  return result;
}
function expand(nodes: readonly Tree[], context: ExpansionContext): MessageUiNode[] {
  const { registry, props, children, path, budget, depth, mode } = context;
  const symbolic = mode === "symbolic";
  const inTemplate = mode !== "source";
  if (depth > LIMIT.depth) fail("Expansion depth exceeded");
  const output: MessageUiNode[] = [];
  for (const node of nodes) {
    if (++budget.count > LIMIT.nodes) fail("Expansion node limit exceeded");
    const charge = (value: string) => { budget.bytes = (budget.bytes ?? 0) + bytes(value); if (budget.bytes > LIMIT.bytes) fail("Expansion byte limit exceeded"); };
    const key = `${path}:${node.offset}`;
    if (node.kind === "text") {
      const text = inTemplate ? interpolate(node.text, props, symbolic) : node.text; if (text.length > LIMIT.value) fail("Text value limit exceeded");
      charge(text); output.push({ kind: "text", key, text }); continue;
    }
    if (node.name === "promi:children") { if (!inTemplate) fail("Children slot outside template"); output.push(...children); continue; }
    const attrs: Record<string, string> = Object.create(null);
    for (const [name, value] of Object.entries(node.attributes)) attrs[name] = inTemplate ? interpolate(value, props, symbolic) : value;
    if (own(MESSAGE_UI_ELEMENTS, node.name)) {
      attributes({ ...node, attributes: attrs }, symbolic);
      for (const value of Object.values(attrs)) charge(value);
      output.push({ kind: "element", key, name: node.name, attributes: attrs, complete: node.complete, children: expand(node.children, { ...context, depth: depth + 1 }) });
    } else {
      const entry = registry.get(node.name); if (!entry) fail(`Unknown component ${node.name}`);
      const values: Record<string, string | number | boolean> = Object.create(null);
      for (const name of Object.keys(attrs)) if (!own(entry.component.props.properties, name)) fail(`Unknown prop ${name}`);
      for (const [name, prop] of Object.entries(entry.component.props.properties)) {
        if (own(attrs, name)) values[name] = symbolic ? attrs[name]! : scalar(attrs[name]!, prop);
        else if (prop.default !== undefined) values[name] = prop.default;
        else if (!symbolic && entry.component.props.required.includes(name)) fail(`Missing prop ${name}`);
        else values[name] = "";
      }
      if (!entry.component.children && node.children.some(child => child.kind === "element" || child.text.trim())) fail("Component does not accept children");
      const supplied = expand(node.children, { ...context, path: `${key}/children`, depth: depth + 1 });
      output.push(...expand(entry.nodes, { ...context, props: values, children: supplied, path: `${key}/${node.name}`, depth: depth + 1, mode: symbolic ? "symbolic" : "template" }));
    }
  }
  return output;
}
export function validateMessageComponentTemplates(components: readonly MessageComponent[]): void { prepare(components); }
export function describeMessageUiComponents(components: readonly MessageComponent[]): string {
  const registry = prepare(components);
  return [
    'Use standalone <promi:ui version="1" id="stable-id" title="Short heading">…</promi:ui> outside Markdown fences. The optional title (plain text, at most 120 characters) heads the collapsible form card. All native elements require html: names. No scripts, URLs, styles, event handlers or raw HTML. For a chart or rich view, write a self-contained HTML file (inline CSS and JS, data: images, no network) and embed it with <promi:html file="/absolute/path.html" title="Short heading" height="320" />; it is display-only. Media tags may stand alone on their own line or sit inside an envelope. HTML files that exist in the read-only documentation tree may also use promi:// references; do not assume a named page is installed. Show local images with <promi:image src="/absolute/path.png" alt="What it shows" caption="Optional" />, or several inside <promi:images layout="grid" title="Optional">…</promi:images>. Other paths must be absolute files in trusted folders; web URLs are not allowed. Plain buttons require type="button" and have no actions; promi:submit is host-owned. Before using pages, images, the canvas or a richer layout, read promi://ui.md.',
    `Native elements: ${Object.keys(MESSAGE_UI_ELEMENTS).sort().map(name => `${name} (${MESSAGE_UI_ELEMENTS[name]!.join(", ")})`).join("; ")}.`,
    `Scoped classes: ${MESSAGE_UI_CLASSES.join(" ")}. Boolean attributes use "true" or "false". Inputs support text, number or checkbox only; buttons are inert. Fields need unique local names. Include all fields, including empty optional values. At most 32 fields and 48 KB of reply values are accepted.`,
    ...[...registry.values()].sort((a, b) => a.component.name.localeCompare(b.component.name, "en")).map(({ component }) => `${component.name}: ${component.description}; children=${component.children}; props=${JSON.stringify({ properties: Object.fromEntries(Object.entries(component.props.properties).sort(([a], [b]) => a.localeCompare(b, "en"))), required: [...component.props.required].sort() })}`),
  ].join("\n");
}
/** Source ranges are UTF-16 offsets (String.slice compatible). Invalid envelopes retain raw text and no nodes. */
export function parseMessageUi(source: string, components: readonly MessageComponent[] = [], streaming = false): readonly MessageUiDocument[] {
  const registry = prepare(components); const documents: MessageUiDocument[] = [];
  let fence: { char: string; length: number } | undefined; let offset = 0; let consumed = 0;
  for (const line of source.split(/(?<=\n)/u)) {
    if (offset < consumed) { offset += line.length; continue; }
    const marker = /^ {0,3}(`{3,}|~{3,})(.*?)(?:\r?\n)?$/u.exec(line);
    if (marker) {
      if (!fence) fence = { char: marker[1]![0]!, length: marker[1]!.length };
      else if (marker[1]![0] === fence.char && marker[1]!.length >= fence.length && !marker[2]!.trim()) fence = undefined;
      offset += line.length; continue;
    }
    if (!fence && offset >= consumed) {
      // A bare page or image tag on its own line is shown as if wrapped in a display-only envelope.
      const media = /^ {0,3}(<(promi:html|promi:images|promi:image)(?=\s|\/|>))/u.exec(line);
      if (media) {
        const start = offset + media[0].length - media[1]!.length;
        const closing = media[2] === "promi:images" ? /<\/promi:images\s*>/u.exec(source.slice(start)) : /\/>/u.exec(source.slice(start));
        const end = closing ? start + closing.index + closing[0].length : source.length;
        const raw = source.slice(start, end);
        const wrapped = `<promi:ui version="1" id="media-${start}">${raw}${closing ? "</promi:ui>" : ""}`;
        const document = envelope(wrapped, raw, start, end, !!closing, registry, documents, streaming);
        if (document) documents.push(document);
        consumed = end;
        offset += line.length;
        continue;
      }
      // Context bodies are opaque, including examples embedded in skills/attachments and unknown
      // XML cards. Only an outer standalone envelope is a native UI boundary.
      const outer = /^ {0,3}<([A-Za-z_][A-Za-z0-9_.:-]*)(?=\s|\/|>)/u.exec(line);
      if (outer && outer[1] !== "promi:ui" && !/\/>\s*$/u.test(line)) {
        const closing = source.indexOf(`</${outer[1]}>`, offset + outer[0].length);
        if (closing >= 0 || outer[1]!.includes(":")) {
          consumed = closing < 0 ? source.length : closing + outer[1]!.length + 3;
          offset += line.length;
          continue;
        }
      }
      const opening = /^ {0,3}(<promi:ui(?=\s|>))/u.exec(line);
      if (opening) {
        const start = offset + opening[0].length - opening[1]!.length;
        const closing = /<\/promi:ui\s*>/u.exec(source.slice(start));
        const close = closing ? start + closing.index : -1;
        const end = closing ? close + closing[0].length : source.length;
        const raw = source.slice(start, end);
        const document = envelope(raw, raw, start, end, close >= 0, registry, documents, streaming);
        if (document) documents.push(document);
        consumed = end;
      }
    }
    offset += line.length;
  }
  const idCounts = new Map<string, number>();
  for (const document of documents) idCounts.set(document.id, (idCounts.get(document.id) ?? 0) + 1);
  return documents.map(document => (idCounts.get(document.id) ?? 0) > 1
    ? { ...document, complete: false, nodes: [], errors: [...document.errors, "Duplicate UI id"] } : document);
}
/** Parse one envelope; `source` is what gets parsed (a bare media tag arrives wrapped), `raw` is what the reply contained. */
function envelope(source: string, raw: string, start: number, end: number, closed: boolean, registry: ReturnType<typeof prepare>, documents: readonly MessageUiDocument[], streaming: boolean): MessageUiDocument | undefined {
  let id = `invalid-${start}`; let title: string | undefined; let nodes: readonly MessageUiNode[] = []; let complete = false; const errors: string[] = [];
  try {
    const parsed = tree(source, streaming && !closed); const root = parsed.nodes[0];
    if (!root || root.kind !== "element" || root.name !== "promi:ui" || parsed.nodes.length !== 1) fail("UI envelope required");
    if (root.attributes.version !== "1" || !identifier.test(root.attributes.id ?? "") || Object.keys(root.attributes).some(key => key !== "version" && key !== "id" && key !== "title")) fail("Invalid UI envelope attributes");
    if (root.attributes.title !== undefined && (!root.attributes.title.trim() || root.attributes.title.length > MESSAGE_UI_TITLE_MAX_LENGTH)) fail("Invalid UI title");
    id = root.attributes.id!; title = root.attributes.title?.trim(); complete = parsed.complete && root.complete;
    if (root.complete && !closed) fail("Envelope must use explicit closing tag");
    nodes = expand(root.children, { registry, props: {}, children: [], path: `source:${start}`, budget: { count: 0 }, depth: 0, mode: "source" });
    structure(nodes);
    const document: MessageUiDocument = { id, ...(title === undefined ? {} : { title }), start, end, raw, complete, nodes, errors: [] };
    messageUiFields(document);
    const ids = new Set<string>();
    walk(nodes, node => {
      const id = node.attributes.id;
      if (id) { if (ids.has(id)) fail("Duplicate local id"); ids.add(id); }
    });
    if (documents.some(document => document.id === id)) fail("Duplicate UI id");
  } catch (error) { errors.push(error instanceof Error ? error.message : "Invalid UI"); nodes = []; complete = false; }
  // An unfinished opening tag is buffered, not an invalid visible shell.
  if (streaming && !closed && !raw.includes(">")) return undefined;
  return { id, ...(title === undefined || errors.length ? {} : { title }), start, end, raw, complete, nodes, errors };
}
function walk(nodes: readonly MessageUiNode[], visit: (node: MessageUiElement) => void): void {
  for (const node of nodes) if (node.kind === "element") { visit(node); walk(node.children, visit); }
}
function textContent(nodes: readonly MessageUiNode[]): string { return nodes.map(node => node.kind === "text" ? node.text : textContent(node.children)).join(""); }
export function messageUiFields(document: MessageUiDocument): readonly MessageUiField[] {
  const fields: MessageUiField[] = []; const names = new Set<string>();
  walk(document.nodes, node => {
    if (!["html:input", "html:select", "html:textarea"].includes(node.name)) return;
    const attrs = node.attributes; const name = attrs.name ?? "";
    if (!identifier.test(name) || names.has(name)) fail("Invalid or duplicate field name"); names.add(name);
    if (fields.length >= 32) fail("Field limit exceeded");
    if (attrs.disabled === "true") fail("Disabled fields cannot be submitted");
    const candidate = node.name === "html:input" ? attrs.type ?? "text" : node.name.slice(5);
    if (candidate !== "text" && candidate !== "number" && candidate !== "checkbox" && candidate !== "select" && candidate !== "textarea") fail("Unsupported field");
    const kind: MessageUiField["kind"] = candidate;
    if (kind !== "checkbox" && attrs.checked !== undefined) fail("Checked only valid on checkbox");
    const maxLength = attrs.maxlength === undefined ? LIMIT.value : Number(attrs.maxlength);
    const minimum = attrs.min === undefined ? undefined : Number(attrs.min); const maximum = attrs.max === undefined ? undefined : Number(attrs.max);
    if (!Number.isInteger(maxLength) || maxLength < 1 || maxLength > LIMIT.value || minimum !== undefined && !Number.isFinite(minimum) || maximum !== undefined && !Number.isFinite(maximum) || minimum !== undefined && maximum !== undefined && minimum > maximum) fail("Invalid field bounds");
    const options = kind === "select" ? node.children.filter((child): child is MessageUiElement => child.kind === "element" && child.name === "html:option").filter(child => child.attributes.disabled !== "true").map(child => child.attributes.value ?? textContent(child.children)) : undefined;
    if (options && (new Set(options).size !== options.length || options.some(option => option.length > LIMIT.value))) fail("Invalid select options");
    const selected = node.children.find(child => child.kind === "element" && child.attributes.selected === "true" && child.attributes.disabled !== "true");
    const selection = selected?.kind === "element" ? selected.attributes.value ?? textContent(selected.children) : options?.[0] ?? "";
    const initialValue = kind === "checkbox" ? attrs.checked === "true" : attrs.value ?? (kind === "textarea" ? textContent(node.children) : kind === "select" ? selection : "");
    fields.push({ name, kind, required: attrs.required === "true", maxLength, ...(minimum === undefined ? {} : { minimum }), ...(maximum === undefined ? {} : { maximum }), ...(options === undefined ? {} : { options }), initialValue });
  });
  return fields;
}
export function validateMessageUiAnswer(document: MessageUiDocument, values: Readonly<Record<string, string | boolean>>): readonly string[] {
  const errors: string[] = [];
  if (!document.complete || document.errors.length) return ["Cannot submit incomplete or invalid UI"];
  let fields: readonly MessageUiField[]; try { fields = messageUiFields(document); } catch (error) { return [error instanceof Error ? error.message : "Invalid fields"]; }
  for (const name of Object.keys(values)) if (!fields.some(field => field.name === name)) errors.push(`Unknown field ${name}`);
  for (const field of fields) {
    if (!own(values, field.name)) { errors.push(`Missing field ${field.name}`); continue; }
    const value = values[field.name];
    if (field.kind === "checkbox") { if (typeof value !== "boolean" || field.required && !value) errors.push(`Invalid checkbox ${field.name}`); continue; }
    if (typeof value !== "string") { errors.push(`Expected string ${field.name}`); continue; }
    if (value.length > field.maxLength || field.required && !value.trim()) errors.push(`Invalid length ${field.name}`);
    if (field.options && !field.options.includes(value)) errors.push(`Invalid option ${field.name}`);
    if (field.kind === "number" && value !== "") {
      const number = Number(value);
      if (!numeric.test(value) || !Number.isFinite(number) || number < (field.minimum ?? -Infinity) || number > (field.maximum ?? Infinity)) errors.push(`Invalid number ${field.name}`);
    }
  }
  // Only validated scalar values are serialized; invalid data remains a diagnostic.
  if (!errors.length && bytes(JSON.stringify(values)) > LIMIT.answerBytes) errors.push("Form reply byte limit exceeded");
  return errors;
}
