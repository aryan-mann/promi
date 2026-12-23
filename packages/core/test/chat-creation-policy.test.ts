import type { Project } from "@promi/protocol";
import { describe, expect, it } from "vitest";

import { chatCreationsRequireApproval, type ChatCreationCaller, type ChatCreationTarget } from "../src/core/chats/creation-policy.js";

const projects: Project[] = ["own", "foreign", "archived"].map((id) => ({
  id, name: id, directory: `/tmp/${id}`, coordinatorChatId: `${id}-coordinator`,
  createdAt: 1, updatedAt: 1, archived: id === "archived",
}));
const normal: ChatCreationCaller = { id: "caller", main: false, regular: true, temporary: false, automation: false };
const callers = {
  main: { ...normal, main: true, regular: false },
  coordinator: { ...normal, project: { id: "own", role: "coordinator" as const } },
  worker: { ...normal, project: { id: "own", role: "thread" as const } },
  normal,
};
const targets = { ordinary: {}, own: { projectId: "own" }, foreign: { projectId: "foreign" } };

describe("host-resolved chat creation policy", () => {
  for (const [role, caller] of Object.entries(callers)) {
    for (const [target, request] of Object.entries(targets)) {
      it(`${role} → ${target}`, () => {
        const free = role === "main" || (role === "coordinator" && target === "own");
        expect(chatCreationsRequireApproval(caller, [request], projects)).toBe(!free);
      });
    }
  }

  it("requires one batch approval if any item is restricted, regardless of order", () => {
    for (const caller of Object.values(callers)) {
      for (const requests of [[targets.own, targets.ordinary], [targets.foreign, targets.own]]) {
        expect(chatCreationsRequireApproval(caller, requests, projects)).toBe(!caller.main);
        expect(chatCreationsRequireApproval(caller, [...requests].reverse(), projects)).toBe(!caller.main);
      }
    }
  });

  it("approves own sub-threads but rejects foreign parents and project-plus-parent", () => {
    expect(chatCreationsRequireApproval(normal, [{ parentChatId: normal.id }], projects)).toBe(true);
    expect(() => chatCreationsRequireApproval(normal, [{ parentChatId: "other" }], projects)).toThrow("own ID");
    expect(() => chatCreationsRequireApproval(normal, [{ parentChatId: normal.id, projectId: "own" }], projects)).toThrow("not both");
    for (const caller of [callers.main, callers.worker, callers.coordinator, { ...normal, automation: true }, { ...normal, temporary: true }]) {
      expect(() => chatCreationsRequireApproval(caller, [{ parentChatId: caller.id }], projects)).toThrow("Only a regular chat outside projects");
    }
  });

  it("rejects archived/missing projects for every caller before an approval", () => {
    for (const caller of Object.values(callers)) {
      for (const projectId of ["missing", "archived"]) {
        expect(() => chatCreationsRequireApproval(caller, [targets.ordinary, { projectId }], projects)).toThrow("Active project not found");
      }
    }
  });

  it("does not grant Main/coordinator exceptions to temporary or automation contexts", () => {
    for (const caller of Object.values(callers)) {
      for (const restriction of [{ automation: true }, { temporary: true }]) {
        const restricted = { ...caller, ...restriction };
        expect(chatCreationsRequireApproval(restricted, [{}], projects)).toBe(true);
        expect(() => chatCreationsRequireApproval(restricted, [targets.own], projects)).toThrow("lasting regular chats");
      }
    }
  });

  it("uses current membership and current target state on a repeated check", () => {
    const request: ChatCreationTarget[] = [targets.own];
    expect(chatCreationsRequireApproval(callers.coordinator, request, projects)).toBe(false);
    expect(chatCreationsRequireApproval(callers.worker, request, projects)).toBe(true);
    expect(() => chatCreationsRequireApproval(callers.coordinator, request, projects.map((p) => ({ ...p, archived: true })))).toThrow("Active project not found");
  });
});
