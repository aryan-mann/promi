import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createProjectFiles, createThreadDirectory, projectDirectory, projectFile, saveProjectInstructions } from "../src/core/chats/project-files.js";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe("project files", () => {
  it("creates an identity-stable project with file-authoritative, revision-checked instructions", () => {
    const root = mkdtempSync(join(tmpdir(), "promi-project-files-"));
    roots.push(root);
    const directory = projectDirectory(root, "Website redesign!", "123e4567-e89b-12d3-a456-426614174000");
    createProjectFiles(directory, "Use the existing design system.\n");
    expect(directory).toContain("website-redesign-");
    expect(projectFile(directory, "plan.md").content).toBe("");
    writeFileSync(join(directory, "plan.md"), "Next: review", { flag: "wx" });
    expect(projectFile(directory, "plan.md").content).toBe("Next: review");
    const before = projectFile(directory, "instructions.md");
    expect(before.content).toContain("existing design system");
    const updated = saveProjectInstructions(directory, "Prefer accessible controls.\n", before.revision);
    expect(updated.revision).not.toBe(before.revision);
    expect(readFileSync(join(directory, "instructions.md"), "utf8")).toBe(updated.content);
    expect(() => saveProjectInstructions(directory, "Stale", before.revision)).toThrow(/changed elsewhere/i);
    expect(createThreadDirectory(directory, "implement-xyz")).toBe(join(directory, "threads", "implement-xyz"));
    expect(() => createThreadDirectory(directory, "implement-xyz")).toThrow();
  });

  it("refuses replacing symlinked project instructions", () => {
    const root = mkdtempSync(join(tmpdir(), "promi-project-files-"));
    roots.push(root);
    const directory = projectDirectory(root, "Safe", "123e4567-e89b-12d3-a456-426614174000");
    createProjectFiles(directory, "Keep this");
    const outside = join(root, "outside.md");
    writeFileSync(outside, "outside");
    symlinkSync(outside, join(directory, "plan.md"));
    expect(() => projectFile(directory, "plan.md")).toThrow(/missing or invalid/i);
    rmSync(join(directory, "instructions.md"));
    symlinkSync(outside, join(directory, "instructions.md"));
    expect(() => projectFile(directory, "instructions.md")).toThrow(/missing or invalid/i);
    expect(() => saveProjectInstructions(directory, "changed", "revision")).toThrow(/missing or invalid/i);
    expect(readFileSync(outside, "utf8")).toBe("outside");
  });
});
