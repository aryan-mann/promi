import { dirname, join, normalize, sep } from "node:path";
import { readNativePluginResource } from "../system/plugins/resource-read.js";
import type { NativeResourceSelection } from "./resource-composer.js";

/**
 * Read-only addresses for things that are not files in a trusted folder, resolved for `read`
 * like promi:// docs: skill://<name> is that skill's SKILL.md, skill://<name>/<file> a file it
 * contains, and prompt://<name> a prompt template. Only the chat's enabled skills and templates
 * resolve; an address grants no other file or process access.
 */
const RESOURCE_URL = /^(skill|prompt):\/\/([a-z0-9][a-z0-9._-]{0,127})(?:\/(.*))?$/u;

export function isResourceUrl(path: string): boolean { return /^(?:skill|prompt):\/\//u.test(path); }

export function resolveResourceUrl(url: string, catalogue: {
  skills(): readonly { name: string; filePath: string; disabled?: boolean }[];
  templates(): readonly { name: string; filePath: string; enabled: boolean }[];
  selection(): NativeResourceSelection;
}): string {
  const match = RESOURCE_URL.exec(url);
  if (!match) throw new Error("Expected skill://<name>[/<file>] or prompt://<name>");
  const [, scheme, name, rest] = match;
  let target: string;
  if (scheme === "prompt") {
    if (rest) throw new Error("prompt://<name> has no files inside it");
    const template = catalogue.templates().find(t => t.name === name && t.enabled);
    if (!template) throw new Error(`No enabled prompt template ${name}`);
    target = template.filePath;
  } else {
    const skill = catalogue.skills().find(s => s.name === name && !s.disabled);
    if (!skill) throw new Error(`No enabled skill ${name}`);
    const relative = normalize(rest || "SKILL.md");
    if (relative === ".." || relative.startsWith(`..${sep}`) || relative.startsWith(sep)) throw new Error("Skill files must stay inside the skill");
    target = join(dirname(skill.filePath), relative);
  }
  // The same containment, link and size checks the old read_resource tool applied.
  return readNativePluginResource(target, catalogue.selection()).path;
}
