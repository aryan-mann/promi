import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";

import { z } from "zod";

export const definitionSchema = z
  .object({
    command: z.array(z.string().min(1)).min(1),
    cwd: z.string().min(1),
    hash: z.string().min(1),
    pinnedFiles: z.array(z.string()),
    approvedAt: z.string(),
  })
  .strict();
export type ServerDefinition = z.infer<typeof definitionSchema>;

export const chatFileSchema = z.object({ servers: z.record(z.string(), definitionSchema) }).strict();

/**
 * Pin a command by hashing its argv plus every argument that names an existing local file and
 * that file's sibling `.lock` (for example `uv lock --script`). Executables found on PATH are not
 * pinned; their identity comes from the environment the user already trusts.
 */
export function fingerprintCommand(
  command: readonly string[],
  cwd: string,
): { hash: string; pinnedFiles: string[] } {
  const pinnedFiles: string[] = [];
  for (const argument of command) {
    if (argument.startsWith("-")) continue;
    const candidate = isAbsolute(argument) ? argument : resolve(cwd, argument);
    if (!isRegularFile(candidate) || pinnedFiles.includes(candidate)) continue;
    pinnedFiles.push(candidate);
    const lock = `${candidate}.lock`;
    if (isRegularFile(lock)) pinnedFiles.push(lock);
  }
  const digest = createHash("sha256");
  digest.update(JSON.stringify({ command, cwd }));
  for (const file of pinnedFiles) {
    digest.update("\0");
    digest.update(file);
    digest.update("\0");
    digest.update(readFileSync(file));
  }
  return { hash: digest.digest("hex").slice(0, 16), pinnedFiles };
}

function isRegularFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
