import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAppPaths } from "@promi/config";
import { expect, it } from "vitest";
import { ensureDevelopmentProjectSkill } from "../src/core/prompts/development-project.js";
import { NativeSkillCatalog } from "../src/core/prompts/skills.js";

it("discovers the development guide without taking over a user's existing skill", () => {
  const home = mkdtempSync(join(tmpdir(), "promi-development-project-"));
  try {
    const paths = createAppPaths({ home, env: {} });
    const filePath = paths.developmentProjectSkillFile;
    expect(ensureDevelopmentProjectSkill(paths)).toBe(filePath);
    const skills = new NativeSkillCatalog(paths.skillsDir, { ownedSkills: [{ filePath, core: true }] });
    try {
      expect(skills.snapshot()).toContainEqual(expect.objectContaining({ name: "development-project", core: true, enabled: true }));
      expect(skills.document("development-project")).toMatchObject({ editable: false });
    } finally { skills.close(); }
    writeFileSync(filePath, "user guide");
    expect(ensureDevelopmentProjectSkill(paths)).toBeUndefined();
    expect(readFileSync(filePath, "utf8")).toBe("user guide");
  } finally { rmSync(home, { recursive: true, force: true }); }
});
