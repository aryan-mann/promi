import { describe, expect, it } from "vitest";

import {
  CanvasRegistry,
  canvasTab,
  defaultCanvasTab,
  defaultCanvasTabLauncher,
  launchableCanvasTabs,
} from "./registry.js";
import { todoFilePath } from "./TodoCanvas.js";
import { canvasRequest, presentedItemRequest } from "./types.js";

describe("canvas registry", () => {
  it("derives stable file tab identity from schema-checked config", () => {
    expect(canvasTab(canvasRequest("file", { path: "/tmp/project/readme.md" }))).toEqual({
      id: "file:/tmp/project/readme.md",
      title: "readme.md",
      request: {
        kind: "file",
        config: { path: "/tmp/project/readme.md" },
      },
      defaultKey: undefined,
    });
  });

  it("marks Project, Todo, Workspace and Promi as default tabs, with Project only inside a project", () => {
    const projectId = "123e4567-e89b-42d3-a456-426614174000";
    expect(defaultCanvasTab("project", projectId)).toEqual({
      ...canvasTab(canvasRequest("project", { projectId })),
      defaultKey: "project",
    });
    expect(defaultCanvasTab("project", undefined)).toBeUndefined();
    expect(defaultCanvasTab("todo", undefined)).toMatchObject({ id: "todo", title: "Todo", defaultKey: "todo" });
    expect(defaultCanvasTab("workspace", undefined)).toMatchObject({ id: "workspace", title: "Workspace", defaultKey: "workspace" });
    const promi = defaultCanvasTab("promi", undefined);
    expect(promi).toMatchObject({ id: "promi", title: "Promi", defaultKey: "promi" });
    expect(promi && defaultCanvasTabLauncher(promi)).toBeUndefined();
    expect(canvasTab(canvasRequest("file_tree", { path: "/Users/example/dev/xyz" }))).toMatchObject({
      id: "file-tree:/Users/example/dev/xyz",
      title: "Files: xyz",
      defaultKey: undefined,
    });
  });

  it("describes closed default tabs for reopening from the picker", () => {
    const todo = defaultCanvasTab("todo", undefined);
    expect(todo && defaultCanvasTabLauncher(todo)).toMatchObject({ label: "Todo", description: "Your todo list", tab: todo });
    expect(defaultCanvasTabLauncher(canvasTab(canvasRequest("file", { path: "/tmp/a.md" })))).toBeUndefined();
  });

  it("maps a presented local review into the Review canvas", () => {
    expect(canvasTab(presentedItemRequest({
      kind: "local_review",
      config: { repoPath: "~/trees/north/north" },
    }))).toMatchObject({
      id: "review:~/trees/north/north",
      title: "Review north",
      request: {
        kind: "review",
        config: { repoPath: "~/trees/north/north" },
      },
    });
  });

  it("rejects invalid config before rendering a registered component", () => {
    expect(() => CanvasRegistry.file.render({ path: "" })).toThrow();
    expect(() => CanvasRegistry.file_tree.render({ path: 42 })).toThrow();
  });

  it("makes Files and Review user-launchable", () => {
    expect(launchableCanvasTabs).toHaveLength(2);
    expect(launchableCanvasTabs).toEqual(expect.arrayContaining([
      expect.objectContaining({
        label: "Files",
        tab: canvasTab(canvasRequest("file_tree", { path: "" })),
      }),
      expect.objectContaining({
        label: "Review changes",
        tab: canvasTab(canvasRequest("review", { repoPath: "" })),
      }),
    ]));
  });

  it("links Todo to the shared workspace task file", () => {
    expect(todoFilePath("/home/example/.agents/workspace/"))
      .toBe("/home/example/.agents/workspace/tasks/todo.md");
  });
});
