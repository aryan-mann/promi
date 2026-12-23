import { dirname, isAbsolute, resolve } from "node:path";
import type { NativeResourceSelection } from "../../chats/resource-composer.js";
import { readResource, within } from "../../chats/resource-files.js";

/** Read approved resource DATA, not the filesystem execution environment. A declared skill
 * includes its contained references; templates authorize only their exact file. No write,
 * Bash, credential, whole plugin-root or child/root identity grant is created. */
export function readNativePluginResource(path: string, selection: NativeResourceSelection) {
  if (!isAbsolute(path)) throw new Error("Resource path must be absolute");
  const logical = resolve(path);
  for (const file of selection.allowedTemplateFiles) {
    if (logical !== file) continue;
    const value = readResource(logical, dirname(file));
    if (value.filePath !== file) throw new Error("Template resource binding changed");
    return { path: value.filePath, baseDir: dirname(file), content: value.raw, revision: value.revision };
  }
  for (const file of selection.allowedSkillFiles) {
    const boundary = dirname(file);
    if (!within(boundary, logical)) continue;
    // Ensure the authorized catalogue file is still the exact canonical binding before
    // serving a reference. readResource also checks symlink/containment/UTF-8/byte limits.
    const skill = readResource(file, boundary);
    if (skill.filePath !== file) throw new Error("Skill resource binding changed");
    const value = readResource(logical, boundary);
    return { path: value.filePath, baseDir: boundary, content: value.raw, revision: value.revision };
  }
  throw new Error("Resource is not in this caller's enabled resource selection");
}
