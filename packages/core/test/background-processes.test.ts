import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createAppPaths } from "@promi/config";
import { afterEach, describe, expect, it } from "vitest";

import {
  BACKGROUND_PROCESSES_SKILL,
  ensureBackgroundProcessesSkill,
} from "../src/core/prompts/background-processes.js";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function scratchPaths() {
  const home = mkdtempSync(join(tmpdir(), "promi-background-processes-"));
  temporaryDirectories.push(home);
  return createAppPaths({ home, env: {} });
}

describe("background-processes skill", () => {
  it("installs and refreshes the managed skill", () => {
    const paths = scratchPaths();

    expect(ensureBackgroundProcessesSkill(paths)).toBe(true);
    expect(readFileSync(paths.backgroundProcessesSkillFile, "utf8")).toBe(
      BACKGROUND_PROCESSES_SKILL,
    );
    expect(BACKGROUND_PROCESSES_SKILL).toContain("expected to take more than three minutes");
    expect(BACKGROUND_PROCESSES_SKILL).toContain("[hc](references/hc.md)");
    expect(BACKGROUND_PROCESSES_SKILL).toContain("Do not leave background jobs or their tabs hanging");
    expect(BACKGROUND_PROCESSES_SKILL).toContain("[Herdr](references/herdr.md)");
    expect(BACKGROUND_PROCESSES_SKILL).toContain("[Zellij](references/zellij.md)");
    expect(BACKGROUND_PROCESSES_SKILL).toContain("[tmux](references/tmux.md)");
    expect(readFileSync(join(paths.backgroundProcessesSkillDir, "references", "hc.md"), "utf8"))
      .toContain("# hc");
    expect(readFileSync(join(paths.backgroundProcessesSkillDir, "references", "herdr.md"), "utf8"))
      .toContain("# Herdr");
    expect(readFileSync(join(paths.backgroundProcessesSkillDir, "references", "zellij.md"), "utf8"))
      .toContain("# Zellij");
    expect(readFileSync(join(paths.backgroundProcessesSkillDir, "references", "tmux.md"), "utf8"))
      .toContain("# tmux");

    writeFileSync(paths.backgroundProcessesSkillFile, "stale skill\n", "utf8");
    expect(ensureBackgroundProcessesSkill(paths)).toBe(true);
    expect(ensureBackgroundProcessesSkill(paths)).toBe(false);
  });
});
