import { existsSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { ResourceBoundaryPins, discoverResources, parseResourceMarkdown, type ResourceDiagnostic, type ResourceFile, type ResourceRoot } from "../chats/resource-files.js";

export interface NativePromptTemplate {
  name: string;
  description: string;
  argumentHint?: string;
  content: string;
  filePath: string;
  revision: string;
  enabled: boolean;
  interrupt: boolean;
  source: "profile" | "shared" | "bundled" | "package";
}
export interface NativePromptTemplateOptions {
  profileRoots: readonly ResourceRoot[];
  sharedRoots?: readonly ResourceRoot[];
  bundledRoots?: readonly ResourceRoot[];
  /** Explicit approved DATA roots, not package specifiers or code loaders. */
  packageRoots?: readonly ResourceRoot[];
}
export interface TemplateExpansion {
  kind: "prompt";
  name: string;
  text: string;
  filePath: string;
  revision: string;
  interrupt: boolean;
  authority: "user-data";
}
interface CatalogTemplate { template: NativePromptTemplate; file: ResourceFile }
export class NativePromptTemplateCatalog {
  private templates: CatalogTemplate[] = [];
  private readonly boundaryPins = new ResourceBoundaryPins();
  private problems: ResourceDiagnostic[] = [];
  private listeners = new Set<() => void>();
  constructor(private readonly options: NativePromptTemplateOptions) { this.reload(); }
  snapshot(): NativePromptTemplate[] { return this.templates.map(t => ({ ...t.template })); }
  diagnostics(): ResourceDiagnostic[] { return this.problems.map(d => ({ ...d })); }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  close(): void { this.listeners.clear(); }
  async refresh(): Promise<void> { this.reload(); }
  expand(name: string, argumentsText = ""): TemplateExpansion {
    const previous = this.templates.find(t => t.template.name === name);
    this.reload();
    const current = this.templates.find(t => t.template.name === name);
    if (!current || !current.template.enabled) throw new Error(`Template ${name} is unavailable or disabled`);
    if (!previous || previous.file.path !== current.file.path || previous.file.filePath !== current.file.filePath || previous.file.boundary !== current.file.boundary || previous.template.source !== current.template.source) throw new Error("Template source changed; request a fresh catalogue");
    const template = current.template;
    return { kind: "prompt", name, text: substituteTemplateArguments(template.content, parseTemplateArguments(argumentsText)), filePath: template.filePath, revision: template.revision, interrupt: template.interrupt, authority: "user-data" };
  }
  private reload(): void {
    const problems: ResourceDiagnostic[] = [];
    const next = new Map<string, CatalogTemplate>();
    const groups: { source: NativePromptTemplate["source"]; roots: readonly ResourceRoot[] }[] = [
      { source: "profile", roots: this.options.profileRoots },
      { source: "shared", roots: this.options.sharedRoots ?? [] },
      { source: "bundled", roots: this.options.bundledRoots ?? [] },
      { source: "package", roots: this.options.packageRoots ?? [] },
    ];
    for (const group of groups) for (const file of discoverResources(this.boundaryPins.roots(group.roots), "template", problems)) {
      try {
        const { fields, body } = parseResourceMarkdown(file.raw);
        const name = basename(file.path, ".md");
        if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/u.test(name)) throw new Error("Invalid template name");
        const first = body.split(/\r?\n/u).find(line => line.trim()) ?? "";
        const description = typeof fields.description === "string" && fields.description ? fields.description : first.slice(0, 60) + (first.length > 60 ? "..." : "");
        const template: NativePromptTemplate = { name, description, content: body, filePath: file.filePath, revision: file.revision, enabled: fields.disabled !== true, interrupt: fields.interrupt === true, source: group.source, ...(typeof fields["argument-hint"] === "string" ? { argumentHint: fields["argument-hint"] } : {}) };
        if (!next.has(name)) next.set(name, { template, file });
      } catch (error) { problems.push({ path: file.path, message: String(error) }); }
    }
    const sorted = [...next.values()].sort((a, b) => a.template.name.localeCompare(b.template.name));
    const changed = JSON.stringify(sorted) !== JSON.stringify(this.templates);
    this.templates = sorted;
    this.problems = problems;
    if (changed) for (const listener of this.listeners) listener();
  }
}

/** Quote grouping only: deliberately NOT a shell parser, no escapes/interpolation/execution. */
export function parseTemplateArguments(text: string): string[] {
  const args: string[] = [];
  let token = "", started = false, quote: string | undefined;
  for (const character of text) {
    if (quote) { if (character === quote) quote = undefined; else token += character; }
    else if (character === '"' || character === "'") { quote = character; started = true; }
    else if (/\s/u.test(character)) { if (started) { args.push(token); token = ""; started = false; } }
    else { token += character; started = true; }
  }
  if (started) args.push(token);
  return args;
}
/** Single-pass familiar $N/$@/$ARGUMENTS, defaults and slices; values never expand recursively. */
export function substituteTemplateArguments(body: string, args: readonly string[]): string {
  const all = args.join(" ");
  return body.replace(/\$\{(\d+|ARGUMENTS|@):-([^}]*)\}|\$\{@:(\d+)(?::(\d+))?\}|\$(ARGUMENTS|@|\d+)/gu,
    (_match: string, target: string | undefined, fallback: string | undefined, start: string | undefined, length: string | undefined, simple: string | undefined) => {
      if (target !== undefined) return (target === "@" || target === "ARGUMENTS" ? all : args[Number(target) - 1]) || fallback || "";
      if (start !== undefined) { const index = Math.max(0, Number(start) - 1); return args.slice(index, length === undefined ? undefined : index + Number(length)).join(" "); }
      return simple === "@" || simple === "ARGUMENTS" ? all : args[Number(simple) - 1] ?? "";
    });
}

export function bundledPromptTemplatesRoot(moduleUrl = import.meta.url): string {
  const roots = [
    fileURLToPath(new URL("./prompts/", moduleUrl)),
    fileURLToPath(new URL("../prompts/", moduleUrl)),
    fileURLToPath(new URL("../../../prompts/", moduleUrl)),
  ];
  const root = roots.find(path => existsSync(path));
  if (!root) throw new Error("Bundled Promi prompt templates are unavailable");
  return root;
}
