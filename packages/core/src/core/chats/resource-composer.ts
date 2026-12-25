import type { AppCommand } from "@promi/protocol";
import type { NativeSkillCatalog, SkillExpansion } from "../prompts/skills.js";
import type { NativePromptTemplateCatalog, TemplateExpansion } from "../prompts/prompt-templates.js";
import { templateInput, type TemplateInput } from "./template-message.js";

/** Host resolves these from the ACTUAL caller principal each request; paths grant no file access. */
export interface NativeResourceSelection {
  allowedSkillFiles: ReadonlySet<string>;
  allowedTemplateFiles: ReadonlySet<string>;
  /** Service-owned commands win name collisions and are dispatched by the service, never here. */
  reservedCommands: ReadonlySet<string>;
}
export interface NativeResourceCatalogues { skills: NativeSkillCatalog; templates: NativePromptTemplateCatalog }
export function nativeResourceCommands(catalogues: NativeResourceCatalogues, selection: NativeResourceSelection): AppCommand[] {
  const commands = new Map<string, AppCommand>();
  for (const template of catalogues.templates.snapshot()) {
    if (!template.enabled || !selection.allowedTemplateFiles.has(template.filePath) || selection.reservedCommands.has(template.name)) continue;
    commands.set(template.name, { name: template.name, description: template.description.slice(0, 500), source: "prompt", ...(template.argumentHint ? { argumentHint: template.argumentHint } : {}) });
  }
  for (const skill of catalogues.skills.promptSkills()) {
    const name = `skill:${skill.name}`;
    if (skill.disabled || !selection.allowedSkillFiles.has(skill.filePath) || selection.reservedCommands.has(name)) continue;
    if (!commands.has(name)) commands.set(name, { name, description: skill.description.slice(0, 500), source: "skill" });
  }
  return [...commands.values()].sort((a, b) => a.name.localeCompare(b.name));
}
export type NativeResourceExpansion = { kind: "unhandled" } | SkillExpansion | (TemplateExpansion & TemplateInput);
/** Run AFTER native command claiming, BEFORE enqueue/steer. Expand once, never redispatch output. */
export function expandNativeResource(text: string, catalogues: NativeResourceCatalogues, selection: NativeResourceSelection): NativeResourceExpansion {
  if (text.length > 128 * 1024) throw new Error("Resource input exceeds limit");
  const match = /^\/([^\s]+)(?:\s+([\s\S]*))?$/u.exec(text);
  const name = match?.[1];
  if (!name || selection.reservedCommands.has(name)) return { kind: "unhandled" };
  let result: NativeResourceExpansion;
  if (name.startsWith("skill:")) {
    const skillName = name.slice(6);
    const skill = catalogues.skills.promptSkills().find(s => s.name === skillName);
    if (!skill || skill.disabled || !selection.allowedSkillFiles.has(skill.filePath)) throw new Error(`Skill ${skillName} is unavailable or disabled`);
    result = catalogues.skills.expand(skillName, match?.[2] ?? "");
    if (!selection.allowedSkillFiles.has(result.filePath)) throw new Error("Skill source is not authorized");
  } else {
    const template = catalogues.templates.snapshot().find(t => t.name === name);
    if (!template) return { kind: "unhandled" };
    if (!template.enabled || !selection.allowedTemplateFiles.has(template.filePath)) throw new Error(`Template ${name} is unavailable or disabled`);
    const input = templateInput(text, name);
    result = { ...catalogues.templates.expand(name, input.note), ...input };
    if (!selection.allowedTemplateFiles.has(result.filePath)) throw new Error("Template source is not authorized");
  }
  const length = result.text.length + (result.kind === "prompt" ? result.context.length : 0);
  if (length > 1024 * 1024) throw new Error("Expanded resource exceeds limit");
  return result;
}

/** DATA-only slash-name autocomplete. null means this helper does not own this caret context.
 * No file/PATH searches, extension providers or argument callbacks. Selection just inserts text. */
export function nativeResourceNameSuggestions(text: string, cursor: number, catalogues: NativeResourceCatalogues, selection: NativeResourceSelection) {
  if (!Number.isInteger(cursor) || cursor < 0 || cursor > text.length) throw new RangeError("Cursor outside text");
  const prefix = text.slice(0, cursor);
  if (!/^\/[^\s]*$/u.test(prefix)) return null;
  const items = nativeResourceCommands(catalogues, selection).filter(c => c.name.startsWith(prefix.slice(1))).slice(0, 50).map(c => ({ value: `/${c.name}`, label: `/${c.name}`, description: c.description }));
  return { prefix, items };
}
export function applyNativeResourceName(text: string, cursor: number, value: string, catalogues: NativeResourceCatalogues, selection: NativeResourceSelection): { text: string; cursor: number } {
  const suggestions = nativeResourceNameSuggestions(text, cursor, catalogues, selection);
  if (!suggestions || !suggestions.items.some(i => i.value === value)) throw new Error("Resource suggestion is no longer available");
  const insertion = `${value} `;
  return { text: insertion + text.slice(cursor), cursor: insertion.length };
}
