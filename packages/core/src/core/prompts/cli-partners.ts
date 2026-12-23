import { dirname, join } from "node:path";
import type { AppPaths } from "@promi/config";

import { writeManagedFile } from "./managed-skill-metadata.js";
import CLI_PARTNERS_SKILL from "./managed-skills/cli-partners/SKILL.md?raw";

import CLI_LAUNCH from "./managed-skills/cli-partners/references/cli-launch.md?raw";

export function ensureCliPartnersSkill(paths: Pick<AppPaths, "cliPartnersSkillFile">): boolean {
  const skillChanged = writeManagedFile(paths.cliPartnersSkillFile, CLI_PARTNERS_SKILL);
  const referenceChanged = writeManagedFile(join(dirname(paths.cliPartnersSkillFile), "references", "cli-launch.md"), CLI_LAUNCH);
  return skillChanged || referenceChanged;
}
