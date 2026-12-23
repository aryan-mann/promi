import { realpathSync, statSync } from "node:fs";
import { relative, sep } from "node:path";

export function isContainedRegularFile(root: string, path: string): boolean {
  return isContainedPath(root, path, "file");
}

export function isContainedDirectory(root: string, path: string): boolean {
  return isContainedPath(root, path, "directory");
}

function isContainedPath(root: string, path: string, kind: "file" | "directory"): boolean {
  try {
    const canonicalRoot = realpathSync(root);
    const canonicalPath = realpathSync(path);
    const child = relative(canonicalRoot, canonicalPath);
    const contained = child !== "" && child !== ".." && !child.startsWith(`..${sep}`);
    const stats = statSync(canonicalPath);
    return contained && (kind === "file" ? stats.isFile() : stats.isDirectory());
  } catch {
    return false;
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function humanize(value: string): string {
  return value
    .split(/[.-]+/u)
    .filter(Boolean)
    .map((part) => `${part[0]?.toUpperCase() ?? ""}${part.slice(1)}`)
    .join(" ");
}

export function truncate(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength - 1)}…`;
}

export function isMissingPath(error: unknown): boolean {
  return ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException | undefined)?.code ?? "");
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
