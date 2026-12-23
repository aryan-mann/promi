import { projectHttp as project } from "@promi/protocol";
import { ZodError } from "zod";
import { AppError } from "../errors.js";
import type { HttpRouteContext } from "../http-helpers.js";
import { jsonRoute } from "./json.js";

const projectStatus = (error: unknown) => error instanceof AppError && error.code === "not_found" ? 404 : 409;
const updateStatus = (error: unknown) => error instanceof ZodError ? 400 : projectStatus(error);

const unavailable = { status: 409, error: "Projects are unavailable" };

function available<T>(value: T | undefined): T {
  if (value === undefined) throw new Error(unavailable.error);
  return value;
}

export function handleProjectRoutes(context: HttpRouteContext): boolean {
  const { service } = context.options;
  const run = jsonRoute(context);
  const { createProject, createProjectThread, readProjectFile, moveProjectUp, renameProject,
    setProjectSnoozedTill, setProjectArchived } = service;
  return run(project.create, error => error instanceof ZodError ? 400 : 409,
    createProject ? async input => available(await createProject.call(service, input)) : unavailable, 80_000)
    || run(project.thread, updateStatus, createProjectThread
      ? async (input, id) => available(await createProjectThread.call(service, id, input)) : unavailable, 80_000)
    || run(project.instructions, projectStatus, readProjectFile
      ? (_, id) => readProjectFile.call(service, id, "instructions.md") : unavailable)
    || run(project.plan, projectStatus, readProjectFile
      ? (_, id) => readProjectFile.call(service, id, "plan.md") : unavailable)
    || run(project.moveUp, projectStatus, moveProjectUp ? (_, id) => moveProjectUp.call(service, id) : unavailable)
    || run(project.rename, updateStatus, renameProject
      ? ({ name }, id) => renameProject.call(service, id, name) : unavailable, 1_000)
    || run(project.update, updateStatus, ({ content, revision }, id) => {
      if (content.length > 60_000) throw new Error("Project instructions are too long");
      return available(service.updateProjectInstructions?.(id, content, revision));
    }, 80_000)
    || run(project.snooze, updateStatus, setProjectSnoozedTill
      ? ({ snoozedTill }, id) => setProjectSnoozedTill.call(service, id, snoozedTill) : unavailable, 1_000)
    || run(project.archive, updateStatus, setProjectArchived
      ? ({ archived }, id) => setProjectArchived.call(service, id, archived) : unavailable, 1_000);
}
