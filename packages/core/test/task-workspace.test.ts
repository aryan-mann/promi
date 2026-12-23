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
  TASK_TEMPLATE,
  TASK_WORKSPACE_SKILL,
  TODO_DOCUMENT,
  ensureTaskWorkspace,
} from "../src/core/prompts/task-workspace.js";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function scratchPaths() {
  const home = mkdtempSync(join(tmpdir(), "promi-task-workspace-"));
  temporaryDirectories.push(home);
  return createAppPaths({ home, env: {} });
}

describe("shared task workspace", () => {
  it("installs the built-in skill and seeds the shared plan template", () => {
    const paths = scratchPaths();

    expect(ensureTaskWorkspace(paths)).toEqual({
      skillChanged: true,
      templateCreated: true,
      todoCreated: true,
    });
    expect(readFileSync(paths.taskWorkspaceSkillFile, "utf8")).toBe(
      TASK_WORKSPACE_SKILL,
    );
    expect(readFileSync(paths.taskTemplateFile, "utf8")).toBe(TASK_TEMPLATE);
    expect(readFileSync(paths.todoFile, "utf8")).toBe(TODO_DOCUMENT);
    expect(TASK_WORKSPACE_SKILL).toContain("name: task-workspace");
    expect(TASK_WORKSPACE_SKILL).toContain("another turn or chat");
    expect(TASK_WORKSPACE_SKILL).toContain("~/.agents/artifacts/<task-name>/");
    expect(TASK_WORKSPACE_SKILL).toContain("$PROMI_ARTIFACTS_DIR");
    expect(TASK_TEMPLATE).toContain("## Key context & references");
    expect(TASK_TEMPLATE).toContain("## Outcome");
  });

  it("updates the product-owned skill without overwriting a customized template", () => {
    const paths = scratchPaths();
    ensureTaskWorkspace(paths);
    writeFileSync(paths.taskWorkspaceSkillFile, "stale skill\n", "utf8");
    writeFileSync(paths.taskTemplateFile, "# My custom template\n", "utf8");
    writeFileSync(paths.todoFile, "# My todo list\n", "utf8");

    expect(ensureTaskWorkspace(paths)).toEqual({
      skillChanged: true,
      templateCreated: false,
      todoCreated: false,
    });
    expect(readFileSync(paths.taskWorkspaceSkillFile, "utf8")).toBe(
      TASK_WORKSPACE_SKILL,
    );
    expect(readFileSync(paths.taskTemplateFile, "utf8")).toBe(
      "# My custom template\n",
    );
    expect(readFileSync(paths.todoFile, "utf8")).toBe("# My todo list\n");
    expect(ensureTaskWorkspace(paths)).toEqual({
      skillChanged: false,
      templateCreated: false,
      todoCreated: false,
    });
  });
});
