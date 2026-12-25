import { lstatSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import type { AppPaths } from "@promi/config";
import { writeManagedFile } from "./managed-skill-metadata.js";
import guide from "./managed-skills/development-project/SKILL.md?raw";

/** Don't adopt a pre-existing user skill or write through a link on upgrade. */
export function ensureDevelopmentProjectSkill(paths: Pick<AppPaths, "developmentProjectSkillFile">) {
  const file = paths.developmentProjectSkillFile;
  const dir = lstatSync(dirname(file), { throwIfNoEntry: false });
  if (dir && !dir.isDirectory()) return;
  const entry = lstatSync(file, { throwIfNoEntry: false });
  const marker = "<!-- promi:managed-development-project -->";
  if (entry && (!entry.isFile() || !readFileSync(file, "utf8").includes(marker))) return;
  writeManagedFile(file, `${guide}\n${marker}\n`);
  return file;
}
