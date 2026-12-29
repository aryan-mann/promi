import { closeSync, fsyncSync, openSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join, relative } from "node:path";
import { MAX_SKILL_DOCUMENT_BYTES, skillDocumentUpdateSchema, skillIdSchema, skillStateSchema, type SkillDocument, type SkillDocumentUpdate, type SkillState, type SkillUpdate } from "@promi/protocol";
import type { PromptSkill } from "./prompt-data.js";
import { ResourceBoundaryPins, discoverResources, parseResourceMarkdown, readResource, revisionOf, setResourceDisabled, type ResourceDiagnostic, type ResourceFile, type ResourceRoot } from "../chats/resource-files.js";

export interface NativeSkillOwnership {
  /** Host inventory, never fields asserted by the skill text. Exact canonical file binding. */
  filePath: string;
  core: boolean;
  hidden?: boolean;
}
export interface NativeSkillCatalogOptions {
  /** Compatibility metadata only; never consulted for ambient project discovery. */
  cwd?: string;
  agentDir?: string;
  sharedSkillsDir?: string;
  sharedSkillsBoundary?: string;
  profileSkillRoots?: readonly ResourceRoot[];
  /** Only NativePluginManager.agentPluginSkillPaths(), already active/published/authorized. */
  agentPluginSkillPaths?: () => readonly string[];
  /** Explicit host-approved data-only resources; no package source resolution. */
  localPackageSkillRoots?: readonly ResourceRoot[];
  ownedSkills?: readonly NativeSkillOwnership[];
}
interface CatalogSkill extends SkillState {
  file: ResourceFile;
  hidden: boolean;
  disableModelInvocation: boolean;
}
export interface SkillExpansion {
  kind: "skill";
  name: string;
  text: string;
  filePath: string;
  baseDir: string;
  revision: string;
  /** Source text is instructions/data, never host authority or a filesystem grant. */
  authority: "user-data";
  interrupt: false;
}

/** Passive SDK-free catalogue. Construction and refresh never create or repair directories. */
export class NativeSkillCatalog {
  private catalog: CatalogSkill[] = [];
  private readonly boundaryPins = new ResourceBoundaryPins();
  private listeners = new Set<() => void>();
  private problems: ResourceDiagnostic[] = [];
  constructor(private readonly root: string, private readonly options: NativeSkillCatalogOptions = {}) { this.reload(); }
  static async create(root: string, options: NativeSkillCatalogOptions = {}): Promise<NativeSkillCatalog> { return new NativeSkillCatalog(root, options); }
  snapshot(): SkillState[] { return this.catalog.filter(s => !s.hidden).map(({ file: _file, hidden: _hidden, disableModelInvocation: _flag, ...state }) => ({ ...state })); }
  diagnostics(): ResourceDiagnostic[] { return this.problems.map(d => ({ ...d })); }
  skillPaths(): string[] { return this.catalog.filter(s => s.enabled).map(s => dirname(s.file.filePath)); }
  readableFilePaths(): string[] { return this.catalog.filter(s => s.enabled).map(s => s.file.filePath); }
  /** Includes hidden core metadata; caller MUST apply actual principal/child/source policy. */
  promptSkills(): PromptSkill[] {
    return this.catalog.map(s => ({ name: s.name, description: s.description, filePath: s.file.filePath, disabled: !s.enabled, disableModelInvocation: s.disableModelInvocation }));
  }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  close(): void { this.listeners.clear(); }
  async refresh(overrides: { agentPluginSkillPaths?: readonly string[]; assertCurrent?: () => void } = {}): Promise<void> { this.reload(overrides); }

  update(id: string, update: SkillUpdate): SkillState {
    const name = skillIdSchema.parse(id);
    if (typeof update.enabled !== "boolean") throw new Error("enabled must be boolean");
    const previous = this.catalog.find(s => s.id === name && !s.hidden);
    this.reload(); // Recheck live plugin authorization and logical link before any write.
    const current = this.catalog.find(s => s.id === name && !s.hidden);
    if (!current) throw new Error(`Unknown skill ${name}`);
    if (!previous || !sameBinding(previous, current) || previous.file.revision !== current.file.revision) throw new Error("Skill source changed; refresh before updating");
    // Shared and package resources are externally owned. Even an update that would
    // leave bytes unchanged is not an authorized profile mutation of those sources.
    if (current.source === "package") throw new Error(`${current.title} is managed by its add-on`);
    if (current.source === "shared") throw new Error(`${current.title} is externally managed`);
    if (current.core && !update.enabled) throw new Error(`${current.title} is a core skill`);
    const fresh = readResource(current.file.path, current.file.boundary);
    if (fresh.filePath !== current.file.filePath || fresh.revision !== current.file.revision) throw new Error("Skill source changed before update");
    const content = setResourceDisabled(fresh.raw, !update.enabled);
    writeSkillFile(fresh, content);
    this.reload();
    const saved = this.snapshot().find(s => s.id === name);
    if (!saved) throw new Error(`Could not reload skill ${name}`);
    return saved;
  }

  document(id: string): SkillDocument {
    const skill = this.documentSkill(id);
    return skillDocument(skill);
  }

  saveDocument(id: string, input: SkillDocumentUpdate): SkillDocument {
    const { content, revision } = skillDocumentUpdateSchema.parse(input);
    const skill = this.documentSkill(id);
    const current = skillDocument(skill);
    if (!current.editable) throw new Error("This skill is managed and cannot be edited here.");
    if (revision !== current.revision) throw new Error("SKILL.md changed elsewhere. Copy your draft before reopening it.");
    if (Buffer.byteLength(content, "utf8") > MAX_SKILL_DOCUMENT_BYTES) throw new Error("SKILL.md is too large.");
    const { fields } = parseResourceMarkdown(content);
    if (fields.name !== skill.name) throw new Error("Keep the skill’s name unchanged.");
    const { file: _file, hidden: _hidden, disableModelInvocation: _flag, ...state } = skill;
    skillStateSchema.parse({ ...state,
      title: typeof fields.title === "string" && fields.title.trim() ? fields.title.trim() : humanTitle(skill.name),
      description: typeof fields.description === "string" ? fields.description.trim() : "",
    });
    writeSkillFile(skill.file, content);
    this.reload();
    return skillDocument({ ...skill, file: { ...skill.file, raw: content, revision: revisionOf(content) } });
  }

  private documentSkill(id: string): CatalogSkill {
    const name = skillIdSchema.parse(id);
    this.reload();
    const skill = this.catalog.find(s => s.id === name && !s.hidden);
    if (!skill) throw new Error("This skill is no longer available.");
    return skill;
  }

  /** Explicit user slash expansion; disable-model-invocation hides model discovery, not this action. */
  expand(name: string, argumentsText = ""): SkillExpansion {
    const previous = this.catalog.find(s => s.name === name);
    this.reload();
    const current = this.catalog.find(s => s.name === name);
    if (!current || !current.enabled) throw new Error(`Skill ${name} is unavailable or disabled`);
    if (!previous || !sameBinding(previous, current)) throw new Error("Skill source changed; request a fresh catalogue");
    const body = parseResourceMarkdown(current.file.raw).body.trim();
    const baseDir = dirname(current.file.filePath);
    const text = `<promi:skill name="${escapeXml(name)}" location="${escapeXml(current.file.filePath)}">\nBase directory for this skill: ${baseDir}\n\n${body}\n</promi:skill>${argumentsText ? `\n\n${argumentsText}` : ""}`;
    return { kind: "skill", name, text, filePath: current.file.filePath, baseDir, revision: current.file.revision, authority: "user-data", interrupt: false };
  }

  private reload(overrides: { agentPluginSkillPaths?: readonly string[]; assertCurrent?: () => void } = {}): void {
    overrides.assertCurrent?.();
    const diagnostics: ResourceDiagnostic[] = [];
    const groups: { roots: readonly ResourceRoot[]; origin: "local" | "shared" | "package" | "fallback" }[] = [
      { roots: [{ path: this.root }, ...(this.options.profileSkillRoots ?? [])], origin: "local" },
      { roots: this.options.sharedSkillsDir ? [{ path: this.options.sharedSkillsDir, boundary: this.options.sharedSkillsBoundary ?? this.options.sharedSkillsDir }] : [], origin: "shared" },
      { roots: this.options.localPackageSkillRoots ?? [], origin: "package" },
      { roots: (overrides.agentPluginSkillPaths ?? this.options.agentPluginSkillPaths?.() ?? []).map(path => ({ path, boundary: path.endsWith("SKILL.md") ? dirname(path) : path })), origin: "package" },
      // Installed skills win even when disabled. Optional built-ins never take over their names.
      { roots: (this.options.ownedSkills ?? []).filter(s => !s.core).map(s => ({ path: s.filePath, boundary: this.root })), origin: "fallback" },
    ];
    const next = new Map<string, CatalogSkill>();
    for (const group of groups) for (const file of discoverResources(this.boundaryPins.roots(group.roots), "skill", diagnostics)) {
      try {
        const { fields } = parseResourceMarkdown(file.raw);
        const name = fields.name;
        if (typeof name !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(name) || typeof fields.description !== "string" || !fields.description.trim()) throw new Error("Skill requires a valid name and description");
        const owned = group.origin === "local" || group.origin === "fallback" ? this.options.ownedSkills?.find(s => s.filePath === file.path && file.filePath === join(file.boundary, relative(this.root, s.filePath))) : undefined;
        if (group.origin === "fallback" && !owned) throw new Error("Optional skill binding changed");
        const state = skillStateSchema.parse({ id: name, name, title: typeof fields.title === "string" && fields.title.trim() ? fields.title.trim() : humanTitle(name), description: fields.description.trim(), enabled: owned?.core === true || fields.disabled !== true, core: owned?.core === true, source: group.origin === "package" ? "package" : group.origin === "shared" ? "shared" : owned ? "built-in" : "installed" });
        if (!next.has(state.id)) next.set(state.id, { ...state, file, hidden: owned?.core === true && owned.hidden === true, disableModelInvocation: fields["disable-model-invocation"] === true });
      } catch (error) { diagnostics.push({ path: file.path, message: String(error) }); }
    }
    overrides.assertCurrent?.();
    const sorted = [...next.values()].sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
    const changed = JSON.stringify(this.catalog) !== JSON.stringify(sorted);
    this.catalog = sorted;
    this.problems = diagnostics;
    if (changed) for (const listener of this.listeners) listener();
  }
}
function skillDocument(skill: CatalogSkill): SkillDocument {
  const { path, filePath, boundary, raw, revision } = skill.file;
  return { content: raw, revision: revisionOf(JSON.stringify([path, filePath, boundary, revision, skill.source])),
    editable: skill.source === "installed" && !skill.core && filePath === join(skill.file.rootPath, "SKILL.md") };
}

function writeSkillFile(file: ResourceFile, content: string): void {
  if (content === file.raw) return;
  const temporary = join(dirname(file.filePath), `.skill-${randomUUID()}.tmp`);
  let created = false;
  try {
    const fd = openSync(temporary, "wx", 0o600);
    created = true;
    try { writeFileSync(fd, content, "utf8"); fsyncSync(fd); } finally { closeSync(fd); }
    const checked = readResource(file.path, file.boundary);
    if (checked.filePath !== file.filePath || checked.revision !== file.revision) throw new Error("Skill source changed before commit");
    renameSync(temporary, file.filePath);
    created = false;
  } finally { if (created) unlinkSync(temporary); }
}

const humanTitle = (name: string): string => { const value = name.replaceAll("-", " "); return value.charAt(0).toUpperCase() + value.slice(1); };
const escapeXml = (value: string): string => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
function sameBinding(a: CatalogSkill, b: CatalogSkill): boolean { return a.file.path === b.file.path && a.file.filePath === b.file.filePath && a.file.boundary === b.file.boundary && a.source === b.source && a.core === b.core; }
export { NativeSkillCatalog as SkillCatalog };
