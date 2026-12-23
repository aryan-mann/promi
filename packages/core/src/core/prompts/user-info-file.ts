import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { MAX_USER_INFO_CHARS, type UserInfoFile } from "@promi/protocol";

const MAX_USER_INFO_BYTES = MAX_USER_INFO_CHARS * 4;

/** The fallback must be stable so a missing file keeps the same optimistic-lock revision. */
export function readUserInfoFile(path: string, fallback: string): UserInfoFile {
  const content = existsSync(path) ? readFileSync(path, "utf8") : fallback;
  assertUserInfoSize(content);
  return { content, revision: revisionOf(content) };
}

export function writeUserInfoFile(
  path: string,
  content: string,
  expectedRevision: string,
  fallback: string,
): UserInfoFile {
  assertUserInfoSize(content);
  const current = readUserInfoFile(path, fallback);
  if (current.revision !== expectedRevision) {
    throw new Error("Your preferences changed elsewhere. Reload them before saving.");
  }

  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, content, "utf8");
    renameSync(temporary, path);
  } catch (error) {
    try {
      unlinkSync(temporary);
    } catch {
      // The temporary file may not have been created or may already have been renamed.
    }
    throw error;
  }
  return { content, revision: revisionOf(content) };
}

function revisionOf(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

function assertUserInfoSize(content: string): void {
  if (content.length > MAX_USER_INFO_CHARS || Buffer.byteLength(content, "utf8") > MAX_USER_INFO_BYTES) {
    throw new Error("Your preferences are too large to edit here.");
  }
}

export const userInfoRevision = revisionOf;

/**
 * One-time move of an older user-info.md into the core.personalization setting. Existing notes in
 * settings are never overwritten; the old file is renamed to `.imported` either way so it is read once.
 */
export function importUserInfoFile(path: string, store: { personalization(): string; setPersonalization(content: string): unknown }): boolean {
  if (!existsSync(path)) return false;
  const content = readFileSync(path, "utf8");
  assertUserInfoSize(content);
  if (!store.personalization() && content.trim()) store.setPersonalization(content);
  renameSync(path, `${path}.imported`);
  return true;
}
