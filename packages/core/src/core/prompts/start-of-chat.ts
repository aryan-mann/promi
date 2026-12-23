import type { AppPaths } from "@promi/config";

import { writeManagedFile } from "./managed-skill-metadata.js";
import START_OF_CHAT_SKILL_SOURCE from "./managed-skills/start-of-chat/SKILL.md?raw";

export const START_OF_CHAT_SKILL = START_OF_CHAT_SKILL_SOURCE;

/** Install Promi's startup skill, replacing any stale or edited copy with the bundled version. */
export function ensureStartOfChatSkill(
  paths: Pick<AppPaths, "startOfChatSkillFile">,
): boolean {
  return writeManagedFile(paths.startOfChatSkillFile, START_OF_CHAT_SKILL);
}
