import type { ChatMetadata, Project, ProjectThread } from "@promi/protocol";
import { expect, it } from "vitest";
import { chatRailAttention } from "./chat-rail-attention.js";

const chat = (id: string, changes: Partial<ChatMetadata> = {}): ChatMetadata => ({
  id, title: id, kind: "chat", archived: false, tags: [], trustedDirectories: [],
  createdAt: 1, updatedAt: 1, lastMessageAt: 1, messageCount: 1, needsAttention: true, ...changes,
});
const project = (id: string, changes: Partial<Project> = {}): Project => ({
  id, name: id, coordinatorChatId: `${id}-coordinator`, directory: "", createdAt: 1, updatedAt: 1, archived: false, ...changes,
});
const thread = (projectId: string, chatId: string): ProjectThread => ({ projectId, chatId, name: chatId, goal: "", createdAt: 1 });

it("ignores ordinary background work and unread badges but counts a waiting worker once", () => {
  const chats = [chat("idle", { visibility: "background", unreadCount: 5 }),
    chat("busy", { visibility: "background" }), chat("approval", { visibility: "background", snoozedTill: 50 })];
  const count = (waiting: string[]) => chatRailAttention(chats, [], [], ["busy", "approval"], waiting, 10);
  expect(count([])).toEqual({ running: 0, unread: 0, needsAction: 0, total: 0 });
  expect(count(["approval", "approval"])).toEqual({ running: 0, unread: 0, needsAction: 1, total: 1 });
});

it("shows work without a notification badge until the unread chat is no longer working", () => {
  const chats = [chat("website", { unreadCount: 1 }), chat("editor", { needsAttention: false })];
  expect(chatRailAttention(chats, [], [], ["website", "editor"], [], 10)).toEqual({ running: 2, unread: 0, needsAction: 0, total: 0 });
  expect(chatRailAttention(chats, [], [], ["editor"], [], 10)).toEqual({ running: 1, unread: 1, needsAction: 0, total: 1 });
});

it("mutes unread badges for snoozed chats, project members and nested children until expiry", () => {
  const chats = [chat("parent", { snoozedTill: 50 }), chat("child", { parentChatId: "parent", parentRelation: "fork" }),
    chat("project-coordinator"), chat("thread", { snoozedTill: 70 })];
  const projects = [project("project", { snoozedTill: 60 })];
  const threads = [thread("project", "thread")];
  const total = (now: number) => chatRailAttention(chats, projects, threads, [], [], now).total;
  expect(total(49)).toBe(0);
  expect(total(50)).toBe(2);
  expect(total(60)).toBe(3);
  expect(total(70)).toBe(4);
});

it("counts a real request once even while running or snoozed, and excludes archived chats and projects", () => {
  const chats = [chat("waiting", { snoozedTill: 50, unreadCount: 2 }), chat("archived", { archived: true }),
    chat("archived-project-coordinator"), chat("hidden"), chat("promi", { kind: "profile" })];
  const projects = [project("archived-project", { archived: true })];
  const waiting = ["waiting", "waiting", "archived", "hidden"];
  expect(chatRailAttention(chats, projects, [thread("archived-project", "hidden")], ["waiting"], waiting, 10)).toEqual({ needsAction: 1, running: 0, unread: 1, total: 2 });
});
