import { existsSync, lstatSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { readUserInfoFile, writeUserInfoFile } from "../prompts/user-info-file.js";

export function projectDirectory(root: string, name: string, id: string): string {
  const slug = name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48) || "project";
  return join(root, `${slug}-${id}`);
}

export function createProjectFiles(directory: string, instructions: string): void {
  mkdirSync(dirname(directory), { recursive: true });
  mkdirSync(directory);
  try {
    mkdirSync(join(directory, "threads"));
    writeFileSync(join(directory, "instructions.md"), instructions, { encoding: "utf8", flag: "wx" });
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

export function projectFile(directory: string, name: "instructions.md" | "plan.md"): {
  content: string;
  revision: string;
} {
  // A plan is optional. Never treat a broken symlink as an absent plan.
  assertRegularProjectFile(directory, name);
  return readUserInfoFile(join(directory, name), "");
}

export function saveProjectInstructions(directory: string, content: string, expectedRevision: string): {
  content: string;
  revision: string;
} {
  assertRegularProjectFile(directory, "instructions.md");
  return writeUserInfoFile(join(directory, "instructions.md"), content, expectedRevision, "");
}

export function createThreadDirectory(projectRoot: string, name: string): string {
  const root = join(projectRoot, "threads");
  if (!existsSync(root) || !lstatSync(root).isDirectory() || lstatSync(root).isSymbolicLink()) {
    throw new Error("Project threads folder is missing or invalid");
  }
  const path = join(root, name);
  mkdirSync(path);
  return path;
}

function assertRegularProjectFile(directory: string, name: string): void {
  if (!existsSync(directory) || lstatSync(directory).isSymbolicLink() || !lstatSync(directory).isDirectory()) {
    throw new Error("Project folder is missing or invalid");
  }
  const file = join(directory, name);
  const entry = lstatSync(file, { throwIfNoEntry: false });
  if (!entry && name === "plan.md") return;
  if (!entry?.isFile()) {
    throw new Error(`Project ${name} is missing or invalid`);
  }
}
