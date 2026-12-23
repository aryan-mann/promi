import type { SkillState } from "@promi/protocol";
import { describe, expect, it } from "vitest";

import {
  SKILL_CATEGORIES,
  skillCategory,
  skillsInCategory,
} from "./SkillSettings.js";

describe("skill settings categories", () => {
  it("shows categories in product order", () => {
    expect(SKILL_CATEGORIES.map((category) => category.label)).toEqual([
      "User",
      "Packages",
      "Optional",
      "Core",
    ]);
  });

  it("classifies metadata and sorts each category alphabetically", () => {
    const skills = [
      skill("zebra-extra", "Zebra", "built-in", false),
      skill("beta-user", "beta", "installed", false),
      skill("alpha-shared", "Alpha shared", "shared", false),
      skill("alpha-extra", "Alpha", "built-in", false),
      skill("core-skill", "Core skill", "built-in", true),
      skill("package-skill", "Package skill", "package", false),
    ];

    expect(skillsInCategory(skills, "extras").map((entry) => entry.title)).toEqual([
      "Alpha",
      "Zebra",
    ]);
    expect(skillsInCategory(skills, "user").map((entry) => entry.title)).toEqual([
      "Alpha shared",
      "beta",
    ]);
    expect(skillCategory(skill("user", "User", "installed", false))).toBe("user");
    expect(skillCategory(skill("shared", "Shared", "shared", false))).toBe("user");
    expect(skillCategory(skill("core", "Core", "built-in", true))).toBe("core");
    expect(skillCategory(skill("package", "Package", "package", false))).toBe("packages");
  });
});

function skill(
  id: string,
  title: string,
  source: SkillState["source"],
  core: boolean,
): SkillState {
  return {
    id,
    name: id,
    title,
    description: `${title} description`,
    enabled: true,
    core,
    source,
  };
}
