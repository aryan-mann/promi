import { describe, expect, it } from "vitest";
import type { ChatMetadata, Project, ProjectThread } from "@promi/protocol";
import {
  collapseProjectEntries, collapseSections, collapseSubthreadEntries, nestedDescendantIds, nestingRoots, organizedSidebarEntries, projectSidebarEntries,
  projectThreadCounts, subthreadsByParent, type ProjectSidebarEntry,
} from "./project-navigation.js";

const project: Project = {
  id: "123e4567-e89b-12d3-a456-426614174000", name: "Website", directory: "/tmp/projects/website",
  coordinatorChatId: "coord", createdAt: 1, updatedAt: 1, archived: false,
};
const thread: ProjectThread = { projectId: project.id, chatId: "thread", name: "implement-xyz", goal: "Build it", createdAt: 2 };
const label = (entry: ProjectSidebarEntry): string =>
  entry.kind === "project" ? entry.project.name : entry.kind === "section" ? `[${entry.label}]`
    : entry.kind === "subthread" ? `  ${entry.chat.id}` : entry.chat.id;
function chat(
  id: string,
  lastMessageAt: number,
  overrides: Partial<ChatMetadata> = {},
): ChatMetadata {
  return { id, title: id, kind: "chat", tags: [], archived: false, trustedDirectories: [],
    createdAt: 1, updatedAt: lastMessageAt, lastMessageAt, messageCount: 1, needsAttention: false,
    ...overrides };
}

describe("background threads", () => {
  const now = 2_000_000_000;
  const worker = chat("thread", now, { visibility: "background", needsAttention: true, unreadCount: 3 });
  const child = chat("child", now - 1, { visibility: "background", parentRelation: "subthread", parentChatId: "root" });
  const root = chat("root", now - 8 * 3_600_000);

  it("partitions before nesting, sorting and the Focus cutoff and preserves project and parent context", () => {
    const items = [worker, child, root, chat("recent", now - 7 * 3_600_000)];
    const entries = organizedSidebarEntries([project], [thread], items, "default", now);
    expect(entries.map(label)).toEqual(["[Projects]", "Website", "[Chats]", "recent", "root",
      "[Background threads]", "thread", "child"]);
    expect(entries.at(-3)).toMatchObject({ count: 2 });
    expect(entries.at(-2)).toMatchObject({ projectName: "Website" });
    expect(entries.at(-1)).toMatchObject({ parentTitle: "root" });
    expect(projectThreadCounts(entries).size).toBe(0);
    expect(subthreadsByParent(entries).size).toBe(0);
    for (const view of ["activity", "focus"] as const) {
      expect(organizedSidebarEntries([project], [thread], items, view, now, new Set(["thread"])).map(label))
        .toEqual(["recent", "root"]);
    }
  });

  it.each(["default", "activity", "focus"] as const)("shows a real interaction once above all disclosures in %s", view => {
    const old = { ...worker, pinned: true, snoozedTill: now + 1, updatedAt: 1, lastMessageAt: 1 };
    const projects = [{ ...project, snoozedTill: now + 10 }];
    const entries = organizedSidebarEntries(projects, [thread], [old], view, now, new Set(["thread"]), new Set(["thread"]));
    expect(collapseSections(entries, new Set(["Pinned", "Background threads", "Snoozed"])).map(label)).toEqual(["thread", "[Snoozed]"]);
    expect(entries[0]).toMatchObject({ chat: old, projectName: "Website" });
    expect(entries.filter(entry => entry.kind === "chat")).toHaveLength(1);
    expect(organizedSidebarEntries(projects, [thread], [old], view, now).map(label))
      .toEqual(view === "default" ? ["[Snoozed]", "Website", "thread"] : ["[Snoozed]", "Website"]);
    expect(old.visibility).toBe("background");
  });

  it("retains a human pin and snooze without leaking work through archived projects or families", () => {
    const pinned = { ...worker, pinned: true };
    const items = [pinned, { ...child, archived: true }];
    expect(organizedSidebarEntries([project], [thread], items, "default", now).map(label))
      .toEqual(["[Pinned]", "thread", "[Projects]", "Website", "[Background threads]", "thread"]);
    expect(organizedSidebarEntries([project], [thread], items, "activity", now)).toEqual([]);
    expect(organizedSidebarEntries([{ ...project, archived: true }], [thread], items, "default", now)).toEqual([]);
    const parent = { ...root, visibility: "background" as const, snoozedTill: now + 10 };
    const visibleChild = { ...child, visibility: "foreground" as const };
    expect(organizedSidebarEntries([], [], [parent, visibleChild], "activity", now).map(label)).toEqual(["[Snoozed]", "child"]);
    expect(organizedSidebarEntries([], [], [parent, visibleChild], "default", now + 10).map(label))
      .toEqual(["[Chats]", "child", "[Background threads]", "root"]);
  });
});

describe("snoozed sidebar partition", () => {
  const now = 2_000_000_000;
  const until = now + 100;

  it.each(["default", "activity", "focus"] as const)("moves a project and every child out of Pinned/Projects exactly once (%s)", (view) => {
    const items = [chat("coord", now, { pinned: true }), chat("thread", 1, { pinned: true }),
      chat("other", now), chat("standalone-snooze", 2, { pinned: true, snoozedTill: until })];
    const entries = organizedSidebarEntries([{ ...project, snoozedTill: until }], [thread], items, view, now);
    expect(entries.map(label)).toEqual([...(view === "default" ? ["[Chats]"] : []), "other", "[Snoozed]", "Website", "thread", "standalone-snooze"]);
    expect(entries.filter((entry) => entry.kind === "chat" && entry.chat.id === "thread")).toHaveLength(1);
    expect(entries.filter((entry) => entry.kind === "chat" && entry.pinned)).toEqual([]);
    expect(items[1]?.pinned).toBe(true);
    expect(items[1]?.snoozedTill).toBeUndefined();
  });

  it("orders projects and chats together by earliest wake-up, preserving each group and stable ties", () => {
    const hour = 60 * 60 * 1_000;
    const second: Project = { ...project, id: "123e4567-e89b-12d3-a456-426614174001",
      coordinatorChatId: "coord2", name: "Earlier project", snoozedTill: now + 2 * hour };
    const later = { ...project, snoozedTill: now + 5 * hour };
    const threads = [thread, { ...thread, projectId: second.id, chatId: "early-worker" },
      { ...thread, chatId: "long-worker" }];
    const items = [chat("late-chat", now, { snoozedTill: now + 6 * hour }),
      chat("thread", 1, { pinned: true }), chat("early-worker", 1),
      chat("long-worker", 1, { snoozedTill: now + 9 * hour }),
      chat("first", 1, { snoozedTill: now + hour }),
      chat("tie-newer", now, { snoozedTill: now + 2 * hour }),
      chat("tie-older", 1, { snoozedTill: now + 2 * hour })];
    const projects = [later, second];
    const entries = organizedSidebarEntries(projects, threads, items, "focus", now);
    expect(entries.map(label)).toEqual(["[Snoozed]", "first", "Earlier project", "early-worker",
      "tie-newer", "tie-older", "Website", "thread", "long-worker", "late-chat"]);
    expect(entries[0]).toEqual({ kind: "section", label: "Snoozed", count: 6 });
    expect(collapseSections(entries, new Set(["Snoozed"]))[0]).toEqual(entries[0]);
    expect(projects.map((item) => item.name)).toEqual(["Website", "Earlier project"]);
    expect(items.map((item) => item.id)).toEqual(["late-chat", "thread", "early-worker", "long-worker", "first", "tie-newer", "tie-older"]);
    expect(organizedSidebarEntries(projects, threads, items, "focus", now + hour).find((entry) =>
      entry.kind === "section" && entry.label === "Snoozed")).toEqual({ kind: "section", label: "Snoozed", count: 5 });
  });

  it("keeps independently snoozed project chats contextual without pinned/project duplicates", () => {
    const items = [chat("coord", now), chat("thread", 1, { pinned: true, snoozedTill: until })];
    const entries = organizedSidebarEntries([project], [thread], items, "focus", now);
    expect(entries.map(label)).toEqual(["Website", "[Snoozed]", "thread"]);
    expect(entries.at(-1)).toEqual({ kind: "chat", chat: items[1], nested: false, projectName: "Website" });
  });

  it("rests below all normal sections and stays reachable with Focus despite old activity", () => {
    const items = [chat("coord", 1), chat("thread", 1, { snoozedTill: until }), chat("old", 1, { snoozedTill: until })];
    const entries = organizedSidebarEntries([project], [thread], items, "focus", now);
    expect(entries.map(label)).toEqual(["[Snoozed]", "thread", "old"]);
    // Opening a snoozed item or expanding its project cannot bypass the section's collapse state.
    const open = collapseProjectEntries(entries, new Set([project.id]), "thread").entries;
    expect(collapseSections(open, new Set(["Snoozed"])).map(label)).toEqual(["[Snoozed]"]);
    expect(collapseSections(open, new Set()).map(label)).toEqual(["[Snoozed]", "thread", "old"]);
  });

  it("restores project ordering, membership and pin placement at expiry, retaining a longer child snooze", () => {
    const second = { ...project, id: "123e4567-e89b-12d3-a456-426614174001", coordinatorChatId: "coord2", name: "Other project" };
    const secondThread = { ...thread, chatId: "longer" };
    const items = [chat("coord", now), chat("coord2", now), chat("thread", now, { pinned: true }),
      chat("longer", now, { pinned: true, snoozedTill: until + 100 }), chat("other", now)];
    const projects = [{ ...project, snoozedTill: until }, second];
    expect(organizedSidebarEntries(projects, [thread, secondThread], items, "default", now).map(label))
      .toEqual(["[Projects]", "Other project", "[Chats]", "other", "[Snoozed]", "Website", "thread", "longer"]);
    expect(organizedSidebarEntries(projects, [thread, secondThread], items, "default", until).map(label))
      .toEqual(["[Pinned]", "thread", "[Projects]", "Website", "thread", "Other project", "[Chats]", "other", "[Snoozed]", "longer"]);
    expect(organizedSidebarEntries(projects, [thread, secondThread], items, "default", until + 100).map(label))
      .toEqual(["[Pinned]", "thread", "longer", "[Projects]", "Website", "thread", "longer", "Other project", "[Chats]", "other"]);
  });

  it("excludes archived projects/members, archived chats and the non-sidebar Main chat", () => {
    const items = [chat("coord", now, { snoozedTill: until }), chat("thread", now, { pinned: true, snoozedTill: until }),
      chat("archived", now, { archived: true, snoozedTill: until }),
      chat("main", now, { kind: "profile", snoozedTill: until }), chat("other", now)];
    expect(organizedSidebarEntries([{ ...project, archived: true, snoozedTill: until }], [thread], items, "default", now).map(label))
      .toEqual(["[Chats]", "other"]);
  });

  it("does not mistake a coordinator's independent chat snooze for project persistence", () => {
    const items = [chat("coord", now, { snoozedTill: until }), chat("thread", now)];
    expect(organizedSidebarEntries([project], [thread], items, "default", now).map(label))
      .toEqual(["[Projects]", "Website", "thread", "[Snoozed]", "coord"]);
  });
});

describe("project sidebar", () => {
  it("counts top-level items in every section before collapsing, respecting Focus and exclusions", () => {
    const now = 2_000_000_000;
    const second = { ...project, id: "123e4567-e89b-12d3-a456-426614174001", name: "Older project", coordinatorChatId: "coord2" };
    const archived = { ...project, id: "123e4567-e89b-12d3-a456-426614174002", name: "Archived", archived: true, coordinatorChatId: "archived-coord" };
    const items = [chat("coord", now), chat("thread", now, { pinned: true }), chat("coord2", 1),
      chat("pin", now, { pinned: true }), chat("recent", now), chat("old", 1),
      chat("main", now, { kind: "profile" }), chat("archived", now, { archived: true }), chat("archived-coord", now)];
    const sections = (entries: ProjectSidebarEntry[]) => entries.filter((entry) => entry.kind === "section");
    const entries = organizedSidebarEntries([project, second, archived], [thread], items, "default", now);
    expect(sections(entries)).toEqual([
      { kind: "section", label: "Pinned", count: 2 },
      { kind: "section", label: "Projects", count: 2 },
      { kind: "section", label: "Chats", count: 2 },
    ]);
    const collapsed = collapseProjectEntries(collapseSections(entries, new Set(["Pinned", "Projects", "Chats"])),
      new Set([project.id]), undefined).entries;
    expect(sections(collapsed)).toEqual(sections(entries));
    const flat = organizedSidebarEntries([project, second, archived], [thread], items, "focus", now);
    expect(flat.map(label)).toEqual(["Website", "thread", "pin", "recent"]);
    expect(flat[1]).toMatchObject({ nested: false, projectName: "Website" });
    expect(sections(organizedSidebarEntries([], [], [chat("only", now)], "default", now)))
      .toEqual([{ kind: "section", label: "Chats", count: 1 }]);
    expect(organizedSidebarEntries([], [], [], "default", now)).toEqual([]);
  });

  it("uses the project item for its coordinator, nests only workers, and leaves standalone chats unassigned", () => {
    const entries = projectSidebarEntries([project], [thread], [chat("coord", 3), chat("thread", 2), chat("other", 4)]);
    expect(entries.map(label)).toEqual(["[Projects]", "Website", "thread", "[Chats]", "other"]);
    expect(entries.filter((entry) => entry.kind === "chat" && entry.nested)).toHaveLength(1);
  });

  it("preserves the supplied project order instead of sorting by recent activity", () => {
    const second: Project = {
      ...project,
      id: "123e4567-e89b-12d3-a456-426614174001",
      name: "Analytics",
      coordinatorChatId: "coord-2",
    };
    const entries = projectSidebarEntries(
      [project, second],
      [],
      [chat("coord", 1), chat("coord-2", 100)],
    );
    expect(entries.map(label)).toEqual(["[Projects]", "Website", "Analytics"]);
  });

  it("moves pinned standalone chats to Pinned and duplicates pinned threads above their project", () => {
    const entries = projectSidebarEntries(
      [project],
      [thread],
      [
        chat("coord", 4, { pinned: true }),
        chat("thread", 3, { pinned: true }),
        chat("standalone", 2, { pinned: true }),
        chat("other", 1),
      ],
    );

    expect(entries.map(label)).toEqual([
      "[Pinned]", "thread", "standalone", "[Projects]", "Website", "thread", "[Chats]", "other",
    ]);
    expect(entries.filter((entry) => entry.kind === "chat" && entry.pinned).map(label))
      .toEqual(["thread", "standalone"]);
    expect(collapseSections(entries, new Set(["Pinned"])).map(label)).toEqual([
      "[Pinned]", "[Projects]", "Website", "thread", "[Chats]", "other",
    ]);
  });

  it("does not surface pinned members of archived projects", () => {
    const entries = projectSidebarEntries(
      [{ ...project, archived: true }],
      [thread],
      [chat("coord", 3, { pinned: true }), chat("thread", 2, { pinned: true }), chat("other", 1)],
    );
    expect(entries).toEqual([{ kind: "section", label: "Chats", count: 1 }, { kind: "chat", chat: chat("other", 1), nested: false }]);
  });

  it("keeps a coordinator-only project visible when its coordinator is recent", () => {
    const entries = projectSidebarEntries([project], [], [chat("coord", 3)]);
    expect(entries).toEqual([{ kind: "section", label: "Projects", count: 1 }, { kind: "project", project }]);
  });

  it("shows only the worker with project context in Focus when its coordinator is old", () => {
    const entries = organizedSidebarEntries([project], [thread], [chat("thread", 3)], "focus", 4);
    expect(entries.map(label)).toEqual(["thread"]);
    expect(entries[0]).toMatchObject({ nested: false, projectName: "Website" });
  });

  it("hides an archived project and its member chats from the sidebar without losing metadata", () => {
    const archived = { ...project, archived: true };
    const entries = projectSidebarEntries([archived], [thread], [chat("coord", 3), chat("thread", 2), chat("other", 4)]);
    expect(entries).toEqual([{ kind: "section", label: "Chats", count: 1 }, { kind: "chat", chat: chat("other", 4), nested: false }]);
    expect(projectSidebarEntries([project], [thread], [chat("coord", 3), chat("thread", 2)]))
      .toHaveLength(3);
  });

  it("hides an inactive project in Focus without showing its threads as unassigned", () => {
    const entries = organizedSidebarEntries([project], [thread], [chat("other", 4)], "focus", 4);
    expect(entries.map(label)).toEqual(["other"]);
  });

  it("collapses a project's threads but keeps the open thread and reports what was hidden", () => {
    const second: ProjectThread = { ...thread, chatId: "thread-2" };
    const entries = projectSidebarEntries([project], [thread, second],
      [chat("coord", 5), chat("thread", 4), chat("thread-2", 3), chat("other", 2)]);
    expect(projectThreadCounts(entries).get(project.id)).toBe(2);

    const collapsed = collapseProjectEntries(entries, new Set([project.id]), "thread-2");
    expect(collapsed.entries.map(label)).toEqual(["[Projects]", "Website", "thread-2", "[Chats]", "other"]);
    expect(collapsed.hidden.get(project.id)?.map((item) => item.id)).toEqual(["thread"]);
    expect(collapseProjectEntries(entries, new Set(), undefined).entries).toHaveLength(entries.length);
  });

  it("collapses a whole section while keeping both labels available to reopen it", () => {
    const entries = projectSidebarEntries([project], [thread], [chat("coord", 3), chat("thread", 2), chat("other", 4)]);
    expect(collapseSections(entries, new Set(["Projects"])).map(label)).toEqual(["[Projects]", "[Chats]", "other"]);
    expect(collapseSections(entries, new Set(["Chats"])).map(label)).toEqual(["[Projects]", "Website", "thread", "[Chats]"]);
  });
});

describe("sub-threads and forks", () => {
  const now = 2_000_000_000;
  const day = 24 * 60 * 60 * 1_000;
  const sub = (id: string, parent: string, at: number, overrides: Partial<ChatMetadata> = {}) =>
    chat(id, at, { parentChatId: parent, parentRelation: "subthread", createdAt: at, ...overrides });

  it("finds the chats an archive takes with it, at any depth", () => {
    const items = [
      chat("parent", now), sub("child", "parent", now), sub("grandchild", "child", now),
      chat("fork", now, { parentChatId: "child", parentRelation: "fork" }), chat("derived", now, { parentChatId: "parent" }),
      sub("loop-a", "loop-b", now), sub("loop-b", "loop-a", now),
    ];
    expect([...nestedDescendantIds(items, "parent")].sort()).toEqual(["child", "fork", "grandchild"]);
    expect([...nestedDescendantIds(items, "loop-a")]).toEqual(["loop-b"]);
  });

  it("nests every descendant one level under its top-level chat and moves the family with its activity", () => {
    const items = [
      chat("parent", now - 10), chat("other", now - 5),
      sub("child", "parent", now - 9), chat("fork", now - 1, { parentChatId: "parent", parentRelation: "fork", createdAt: now - 8 }),
      sub("grandchild", "child", now - 7, { archived: false }),
      // Merely derived chats (created by another chat without nesting) stay standalone.
      chat("derived", now - 20, { parentChatId: "parent" }),
    ];
    expect(nestingRoots(items, [], []).get("grandchild")).toBe("parent");
    const entries = organizedSidebarEntries([], [], items, "default", now);
    expect(entries.map(label)).toEqual(["[Chats]", "parent", "  child", "  fork", "  grandchild", "other", "derived"]);
    expect(entries[0]).toEqual({ kind: "section", label: "Chats", count: 3 });
    expect(subthreadsByParent(entries).get("parent")?.map((item) => item.id)).toEqual(["child", "fork", "grandchild"]);
  });

  it("collapses a parent's sub-threads but keeps the open one visible", () => {
    const entries = organizedSidebarEntries([], [], [chat("parent", now), sub("a", "parent", now - 2), sub("b", "parent", now - 1)], "default", now);
    expect(collapseSubthreadEntries(entries, new Set(["parent"]), "b").map(label)).toEqual(["[Chats]", "parent", "  b"]);
    expect(collapseSubthreadEntries(entries, new Set(), undefined)).toEqual(entries);
  });

  it("shows children standalone once their parent is archived or in a project, and keeps projects unchanged", () => {
    const archived = organizedSidebarEntries([], [], [chat("parent", now, { archived: true }), sub("child", "parent", now)], "default", now);
    expect(archived.map(label)).toEqual(["[Chats]", "child"]);
    const inProject = organizedSidebarEntries([project], [thread], [chat("coord", now), chat("thread", now - 1),
      sub("child", "thread", now - 2), chat("fork", now - 3, { parentChatId: "coord", parentRelation: "fork" })], "default", now);
    expect(inProject.map(label)).toEqual(["[Projects]", "Website", "thread", "[Chats]", "child", "fork"]);
  });

  it("keeps only a recent sub-thread in Focus and lists pinned and snoozed children sensibly", () => {
    const focus = organizedSidebarEntries([], [], [chat("parent", now - 2 * day), sub("recent", "parent", now - 1),
      sub("old", "parent", now - 3 * day)], "focus", now);
    expect(focus.map(label)).toEqual(["recent"]);
    expect(focus[0]).toMatchObject({ parentTitle: "parent" });
    const until = now + 1_000;
    const mixed = organizedSidebarEntries([], [], [chat("parent", now), sub("pinned", "parent", now - 3, { pinned: true }),
      sub("snoozed", "parent", now - 2, { snoozedTill: until })], "default", now);
    expect(mixed.map(label)).toEqual(["[Pinned]", "pinned", "[Chats]", "parent", "  pinned", "[Snoozed]", "snoozed"]);
    expect(mixed.find((entry) => entry.kind === "chat" && entry.chat.id === "snoozed")).toMatchObject({ parentTitle: "parent" });
    const snoozedParent = organizedSidebarEntries([], [], [chat("parent", now, { snoozedTill: until }), sub("child", "parent", now)], "default", now);
    expect(snoozedParent.map(label)).toEqual(["[Snoozed]", "parent", "  child"]);
  });
});
