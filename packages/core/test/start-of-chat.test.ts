import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  START_OF_CHAT_SKILL,
  ensureStartOfChatSkill,
} from "../src/core/prompts/start-of-chat.js";

describe("start-of-chat skill", () => {
  it("installs the Promi-owned skill and replaces stale or edited copies", () => {
    const root = mkdtempSync(join(tmpdir(), "prom-start-of-chat-"));
    const file = join(root, "skills", "start-of-chat", "SKILL.md");

    expect(ensureStartOfChatSkill({ startOfChatSkillFile: file })).toBe(true);
    expect(readFileSync(file, "utf8")).toBe(START_OF_CHAT_SKILL);
    expect(START_OF_CHAT_SKILL).toContain("name: start-of-chat");
    expect(START_OF_CHAT_SKILL).toContain("source: built-in");
    expect(START_OF_CHAT_SKILL).toContain("core: true");
    expect(START_OF_CHAT_SKILL).toContain("hidden: true");
    expect(START_OF_CHAT_SKILL).toContain("Ask the minimum necessary clarifying questions");
    expect(START_OF_CHAT_SKILL).not.toContain("tag catalogue");
    expect(START_OF_CHAT_SKILL).toContain("one fitting emoji unless the human set or removed it");
    expect(START_OF_CHAT_SKILL).toContain("skip it entirely if the goal is unchanged");
    expect(START_OF_CHAT_SKILL).toContain("roughly 30 meaningful human turns");
    expect(ensureStartOfChatSkill({ startOfChatSkillFile: file })).toBe(false);

    writeFileSync(file, `${START_OF_CHAT_SKILL}\nAlways check my calendar first.\n`);
    expect(ensureStartOfChatSkill({ startOfChatSkillFile: file })).toBe(true);
    expect(readFileSync(file, "utf8")).toBe(START_OF_CHAT_SKILL);
  });
});
