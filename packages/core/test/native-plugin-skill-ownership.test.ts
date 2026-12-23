// UNRUN. Actual resource files/catalogue: external ownership is not inferred from YAML.
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { NativeSkillCatalog } from "../src/core/prompts/skills.js";
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
it("refuses shared and package updates including same-value requests, but permits profile-owned toggles", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "native-skill-owner-"))); roots.push(root);
  const profile = join(root, "profile"), shared = join(root, "shared"), addon = join(root, "addon");
  const seed = (dir: string, name: string) => { mkdirSync(dir, { recursive: true }); const file = join(dir, "SKILL.md"); writeFileSync(file, `---\nname: ${name}\ndescription: Test ${name}\n---\nContent ${name}`); return file; };
  const local = seed(join(profile, "local"), "local"), external = seed(join(shared, "shared"), "shared"), packaged = seed(join(addon, "package"), "package");
  const skills = new NativeSkillCatalog(profile, { sharedSkillsDir: shared, localPackageSkillRoots: [{ path: addon }] });
  const before = [external, packaged].map(file => readFileSync(file, "utf8"));
  for (const name of ["shared", "package"]) for (const enabled of [true, false]) expect(() => skills.update(name, { enabled })).toThrow(/managed/u);
  expect([external, packaged].map(file => readFileSync(file, "utf8"))).toEqual(before);
  expect(readdirSync(join(shared, "shared"))).toEqual(["SKILL.md"]); expect(readdirSync(join(addon, "package"))).toEqual(["SKILL.md"]);
  expect(skills.expand("shared").text).toContain("Content shared"); expect(skills.expand("package").text).toContain("Content package");
  expect(skills.update("local", { enabled: false }).enabled).toBe(false); expect(readFileSync(local, "utf8")).toContain("disabled: true");
  expect(skills.update("local", { enabled: true }).enabled).toBe(true);
});
