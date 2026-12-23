// UNRUN. Pure bounded data-reader tests; not native app/tool integration evidence.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { readNativePluginResource } from "../src/core/system/plugins/resource-read.js";
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
it("reads only declared skill data/references and exact templates, never symlink escapes or template siblings", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "native-resource-read-"))); roots.push(root);
  const folder = join(root, "skills/plan"), prompts = join(root, "prompts"); mkdirSync(folder, { recursive: true }); mkdirSync(prompts);
  const skill = join(folder, "SKILL.md"), reference = join(folder, "reference.md"), template = join(prompts, "summarize.md"), privateFile = join(root, "private.txt");
  writeFileSync(skill, "---\nname: plan\ndescription: Planning\n---\nRead reference.md"); writeFileSync(reference, "Reference data"); writeFileSync(template, "Summarize $1"); writeFileSync(privateFile, "Not resource data"); writeFileSync(join(prompts, "private.md"), "Not declared");
  symlinkSync(privateFile, join(folder, "escape.md"));
  const selection = { allowedSkillFiles: new Set([skill]), allowedTemplateFiles: new Set([template]), reservedCommands: new Set<string>() };
  expect(readNativePluginResource(skill, selection).content).toContain("Read reference.md");
  expect(readNativePluginResource(reference, selection).content).toBe("Reference data");
  expect(readNativePluginResource(template, selection).content).toBe("Summarize $1");
  for (const denied of [privateFile, join(folder, "escape.md"), join(prompts, "private.md"), "relative.md"]) expect(() => readNativePluginResource(denied, selection)).toThrow();
  selection.allowedSkillFiles.clear(); expect(() => readNativePluginResource(reference, selection)).toThrow(/selection/u);
});
