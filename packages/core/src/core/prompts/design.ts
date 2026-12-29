import { lstatSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AppPaths } from "@promi/config";
import { parseResourceMarkdown, readResource, setResourceDisabled } from "../chats/resource-files.js";
import { writeManagedFile } from "./managed-skill-metadata.js";
import guide from "./managed-skills/design/SKILL.md?raw";
import artDirection from "./managed-skills/design/references/art-direction.md?raw";
import interactionAudit from "./managed-skills/design/references/interaction-audit.md?raw";
import motion from "./managed-skills/design/references/motion.md?raw";

const references = { "art-direction.md": artDirection, "interaction-audit.md": interactionAudit, "motion.md": motion };

/** Refresh only our copy. Settings owns the disabled flag across upgrades. */
export function ensureDesignSkill({ skillsDir, designSkillFile: file }: Pick<AppPaths, "skillsDir" | "designSkillFile">) {
  const marker = "<!-- promi:managed-design -->";
  if (!lstatSync(skillsDir, { throwIfNoEntry: false })?.isDirectory()) return;
  const dir = lstatSync(dirname(file), { throwIfNoEntry: false });
  if (dir && !dir.isDirectory()) return;
  const entry = lstatSync(file, { throwIfNoEntry: false });
  let disabled = false;
  if (entry) {
    if (!entry.isFile() || entry.nlink !== 1) return;
    try {
      const { raw } = readResource(file, skillsDir);
      if (!raw.endsWith(`${marker}\n`)) return;
      disabled = parseResourceMarkdown(raw).fields.disabled === true;
    } catch { return; } // Leave an unreadable or malformed optional skill alone.
  }
  const folder = join(dirname(file), "references");
  const referenceDir = lstatSync(folder, { throwIfNoEntry: false });
  if (referenceDir && !referenceDir.isDirectory()) return;
  const files = Object.entries(references).map(([name, content]) => ({ path: join(folder, name), content }));
  // Check the entire set before publishing a guide that tells the model to read it.
  for (const { path } of files) {
    const existing = lstatSync(path, { throwIfNoEntry: false });
    if (!existing) continue;
    if (!existing.isFile() || existing.nlink !== 1) return;
    try {
      if (!readResource(path, skillsDir).raw.endsWith(`${marker}\n`)) return;
    } catch { return; }
  }
  for (const { path, content } of files) writeManagedFile(path, `${content}\n${marker}\n`);
  writeManagedFile(file, `${setResourceDisabled(guide, disabled)}\n${marker}\n`);
  return file;
}
