import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { AppPaths } from "@promi/config";

import BACKGROUND_PROCESSES_SKILL_SOURCE from "./managed-skills/background-processes/SKILL.md?raw";
import HC_REFERENCE from "./managed-skills/background-processes/references/hc.md?raw";
import HERDR_REFERENCE from "./managed-skills/background-processes/references/herdr.md?raw";
import TMUX_REFERENCE from "./managed-skills/background-processes/references/tmux.md?raw";
import ZELLIJ_REFERENCE from "./managed-skills/background-processes/references/zellij.md?raw";

export const BACKGROUND_PROCESSES_SKILL = BACKGROUND_PROCESSES_SKILL_SOURCE;

/** Install the complete product-owned background-process skill, replacing stale managed files. */
export function ensureBackgroundProcessesSkill(
  paths: Pick<AppPaths, "backgroundProcessesSkillFile">,
): boolean {
  const skillDirectory = dirname(paths.backgroundProcessesSkillFile);
  const files = [
    [paths.backgroundProcessesSkillFile, BACKGROUND_PROCESSES_SKILL],
    [join(skillDirectory, "references", "hc.md"), HC_REFERENCE],
    [join(skillDirectory, "references", "herdr.md"), HERDR_REFERENCE],
    [join(skillDirectory, "references", "zellij.md"), ZELLIJ_REFERENCE],
    [join(skillDirectory, "references", "tmux.md"), TMUX_REFERENCE],
  ] as const;
  return files.reduce(
    (changed, [file, content]) => writeManagedFile(file, content) || changed,
    false,
  );
}

function writeManagedFile(file: string, content: string): boolean {
  let current: string | undefined;
  try {
    current = readFileSync(file, "utf8");
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
  if (current === content) return false;

  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temporary, content, { encoding: "utf8", mode: 0o600 });
  renameSync(temporary, file);
  return true;
}
