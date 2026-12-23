import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAppPaths } from "@promi/config";
import { expect, it } from "vitest";

import { ensureCliPartnersSkill } from "../src/core/prompts/cli-partners.js";
import { NativeSkillCatalog } from "../src/core/prompts/skills.js";

it("installs and refreshes CLI partners as a visible, immutable core skill", () => {
  const home = mkdtempSync(join(tmpdir(), "promi-cli-partners-"));
  try {
    const paths = createAppPaths({ home, env: {} });
    expect(ensureCliPartnersSkill(paths)).toBe(true);
    expect(ensureCliPartnersSkill(paths)).toBe(false);
    writeFileSync(paths.cliPartnersSkillFile, "stale copy\n");
    expect(ensureCliPartnersSkill(paths)).toBe(true);

    const reference = join(paths.cliPartnersSkillDir, "references", "cli-launch.md");
    const bundledReference = readFileSync(reference, "utf8");
    for (const heading of ["Claude Code", "Pi", "Codex", "Antigravity"]) {
      expect(bundledReference).toContain(`## ${heading} (`);
    }
    writeFileSync(reference, "stale reference\n");
    expect(ensureCliPartnersSkill(paths)).toBe(true);
    expect(readFileSync(reference, "utf8")).toBe(bundledReference);

    const skills = new NativeSkillCatalog(paths.skillsDir, {
      ownedSkills: [{ filePath: paths.cliPartnersSkillFile, core: true }],
    });
    try {
      expect(skills.snapshot()).toContainEqual(expect.objectContaining({ name: "cli-partners", core: true, enabled: true }));
      expect(skills.document("cli-partners")).toMatchObject({ editable: false });
      expect(() => skills.update("cli-partners", { enabled: false })).toThrow("core skill");
      expect(skills.readableFilePaths()).toContain(paths.cliPartnersSkillFile);
    } finally {
      skills.close();
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
