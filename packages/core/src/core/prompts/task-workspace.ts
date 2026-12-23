import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

import type { AppPaths } from "@promi/config";

export const TODO_DOCUMENT = `# Todo

`;

export const TASK_TEMPLATE = `# <Task name>

## Purpose

Describe what the user wants and what successful completion looks like.

## High-level todos

- [ ] First meaningful step
- [ ] Second meaningful step
- [ ] Review the result

## Current status

Status: active

Briefly describe progress, blockers, and the next step.

## Key context & references

- Add important facts, constraints, decisions, source links, or artifact links.

## Outcome

Fill this in when the task is complete, including the primary artifact or result.
`;

export const TASK_WORKSPACE_SKILL = `---
name: task-workspace
title: Task workspace
description: Maintains durable task plans and artifacts shared across chats. Use for non-trivial work with multiple meaningful steps, generated artifacts, or work that may continue in another turn or chat.
source: built-in
core: true
---

# Task workspace

Use the shared tasks directory, normally \`~/.agents/workspace/tasks\`.

## In a project

If your system prompt has a **Project Thread** or **Project Coordinator** section, do not create a
task under \`tasks/\`. The project already gives the work a durable home:

- **Project thread:** your thread folder (your working directory) is your task. Keep your own
  \`plan.md\` there, using \`tasks/template.md\` as the format, and put the thread's deliverables in
  that folder too. Treat the project's \`plan.md\` and sibling thread folders as read-only.
- **Project coordinator:** the project's \`plan.md\` is the task plan; keep it current instead.

The rest of this skill (keeping the plan current, resuming from it, and recording outcomes) applies
the same way to those files.

## When to create a task

Use a task when work has multiple meaningful steps, produces an artifact, or may continue in
another turn or chat. Do not create one for a direct answer, tiny edit, or trivial action.

## Workflow

1. Look for an existing task with the same user goal before creating one.
2. If none exists, create a readable kebab-case directory under \`tasks/\`, copy
   \`tasks/template.md\` to \`<task>/plan.md\`, and fill in the purpose and high-level todos.
3. Keep \`plan.md\` concise and current at meaningful checkpoints and before ending a turn:
   - check off completed todos;
   - summarize progress, blockers, and the exact next step under Current status;
   - retain important facts, constraints, decisions, and links under Key context & references.
4. Put every generated or collected task deliverable under
   \`~/.agents/artifacts/<task-name>/\`. In shell commands, create that path beneath
   \`$PROMI_ARTIFACTS_DIR\`; sandboxed Bash intentionally has a synthetic home directory.
   Keep only task state in the task directory, and link important artifacts from plan.md using
   absolute paths.
5. When resuming a task, read plan.md first, then only the referenced artifacts needed for the next
   step.
6. When complete, set Current status to \`complete\` and fill in Outcome with the result and primary
   artifact.

Record concise decisions and useful context, never hidden chain-of-thought. Never store credentials,
tokens, or unrelated personal data in a task.
`;

export interface EnsureTaskWorkspaceResult {
  readonly skillChanged: boolean;
  readonly templateCreated: boolean;
  readonly todoCreated: boolean;
}

/**
 * Install Promi's managed task skill and seed user-owned task documents once.
 *
 * The skill follows product updates, while template.md and todo.md are never overwritten after
 * creation so the user can customize their planning format and checklist.
 */
export function ensureTaskWorkspace(
  paths: Pick<AppPaths, "taskWorkspaceSkillFile" | "taskTemplateFile" | "todoFile">,
): EnsureTaskWorkspaceResult {
  return {
    skillChanged: writeManagedFile(
      paths.taskWorkspaceSkillFile,
      TASK_WORKSPACE_SKILL,
    ),
    templateCreated: writeInitialFile(paths.taskTemplateFile, TASK_TEMPLATE),
    todoCreated: writeInitialFile(paths.todoFile, TODO_DOCUMENT),
  };
}

function writeManagedFile(file: string, contents: string): boolean {
  let current: string | undefined;
  try {
    current = readFileSync(file, "utf8");
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  if (current === contents) return false;

  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temporary, contents, { encoding: "utf8", mode: 0o600 });
  renameSync(temporary, file);
  return true;
}

function writeInitialFile(file: string, contents: string): boolean {
  mkdirSync(dirname(file), { recursive: true });
  try {
    writeFileSync(file, contents, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    return true;
  } catch (error) {
    if (isAlreadyPresent(error)) return false;
    throw error;
  }
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function isAlreadyPresent(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "EEXIST";
}
