import { constants, closeSync, fstatSync, openSync, opendirSync, readSync, realpathSync, lstatSync } from "node:fs";
import { createHash } from "node:crypto";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { isMap, isScalar, parseDocument } from "yaml";

export const RESOURCE_LIMITS = { fileBytes: 512 * 1024, totalBytes: 8 * 1024 * 1024, entries: 4096, files: 1024, depth: 8, roots: 128 } as const;
export interface ResourceRoot { path: string; boundary?: string; canonicalBoundary?: string }
/** Pin each configured boundary for this catalogue lifetime, including across root-link swaps. */
export class ResourceBoundaryPins {
  private readonly pins = new Map<string, string>();
  roots(roots: readonly ResourceRoot[]): ResourceRoot[] {
    if (roots.length > RESOURCE_LIMITS.roots) throw new Error("Resource root limit exceeded");
    return roots.map(root => {
      const boundary = root.boundary ?? root.path;
      let canonical = this.pins.get(boundary);
      if (!canonical) { try { canonical = realpathSync(boundary); this.pins.set(boundary, canonical); } catch { /* absent roots are not initialized */ } }
      return canonical ? { ...root, canonicalBoundary: canonical } : root;
    });
  }
}
export interface ResourceFile {
  /** Logical discovery path retained to detect removed/replaced marketplace links. */
  path: string;
  filePath: string;
  boundary: string;
  rootPath: string;
  raw: string;
  revision: string;
}
export interface ResourceDiagnostic { path: string; message: string }
export function within(root: string, child: string): boolean {
  const rel = relative(root, child);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`));
}
export const revisionOf = (raw: string): string => createHash("sha256").update(raw).digest("hex");

/** Bounded descriptor read. No creation, FIFO/device reads or final-component symlink following. */
export function readResource(path: string, boundary: string, options?: { requireUnlinked?: boolean }): ResourceFile {
  const canonicalBoundary = realpathSync(boundary);
  const canonical = realpathSync(path);
  if (options?.requireUnlinked && (canonicalBoundary !== boundary || canonical !== path)) throw new Error("Linked resource");
  if (!within(canonicalBoundary, canonical)) throw new Error("Resource escapes its configured boundary");
  const fd = openSync(canonical, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if ((options?.requireUnlinked && stat.nlink !== 1) || !stat.isFile() || stat.size > RESOURCE_LIMITS.fileBytes) throw new Error("Resource is not a bounded regular file");
    const buffer = Buffer.alloc(RESOURCE_LIMITS.fileBytes + 1);
    let size = 0;
    while (size < buffer.length) {
      const n = readSync(fd, buffer, size, buffer.length - size, null);
      if (!n) break;
      size += n;
    }
    if (size > RESOURCE_LIMITS.fileBytes) throw new Error("Resource exceeds file limit");
    const after = fstatSync(fd);
    const linked = lstatSync(canonical);
    if ((options?.requireUnlinked && after.nlink !== 1) || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || linked.dev !== stat.dev || linked.ino !== stat.ino || realpathSync(canonical) !== canonical || realpathSync(path) !== canonical || realpathSync(boundary) !== canonicalBoundary) throw new Error("Resource changed during read");
    const raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buffer.subarray(0, size));
    return { path, filePath: canonical, boundary: canonicalBoundary, rootPath: canonicalBoundary, raw, revision: revisionOf(raw) };
  } finally { closeSync(fd); }
}

/** Streams directory entries with a total traversal budget; cycles and escapes are refused. */
export function discoverResources(roots: readonly ResourceRoot[], kind: "skill" | "template", diagnostics: ResourceDiagnostic[]): ResourceFile[] {
  const result: ResourceFile[] = [];
  let entries = 0, totalBytes = 0;
  const append = (file: ResourceFile): void => {
    totalBytes += Buffer.byteLength(file.raw, "utf8");
    if (totalBytes > RESOURCE_LIMITS.totalBytes) throw new Error("Resource total byte limit exceeded");
    result.push(file);
  };
  if (roots.length > RESOURCE_LIMITS.roots) diagnostics.push({ path: "", message: "Resource root limit exceeded" });
  for (const root of roots.slice(0, RESOURCE_LIMITS.roots)) {
    const seen = new Set<string>();
    let boundary: string;
    try {
      boundary = realpathSync(root.boundary ?? root.path);
      if (root.canonicalBoundary && root.canonicalBoundary !== boundary) throw new Error("Configured resource boundary changed");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") diagnostics.push({ path: root.path, message: String(error) });
      continue;
    }
    const visit = (path: string, depth: number): void => {
      if (entries >= RESOURCE_LIMITS.entries || totalBytes > RESOURCE_LIMITS.totalBytes || result.length >= RESOURCE_LIMITS.files) throw new Error("Resource traversal limit exceeded");
      const canonical = realpathSync(path);
      if (!within(boundary, canonical)) throw new Error("Resource escapes its configured boundary");
      // A direct file root is supported without stat-following arbitrary non-regular files.
      let directory;
      try { directory = opendirSync(canonical); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOTDIR") throw error;
        if (kind === "skill" ? basename(path) === "SKILL.md" : path.endsWith(".md")) {
          const file = readResource(path, boundary);
          file.rootPath = kind === "skill" ? dirname(file.filePath) : boundary;
          append(file);
        }
        return;
      }
      // Familiar template directories are shallow; skill trees may contain grouping folders.
      if ((kind === "template" && depth > 0) || seen.has(canonical)) { directory.closeSync(); return; }
      seen.add(canonical);
      const children: string[] = [];
      try {
        for (let entry = directory.readSync(); entry; entry = directory.readSync()) {
          if (++entries > RESOURCE_LIMITS.entries) throw new Error("Resource directory entry limit exceeded");
          if (!entry.name.startsWith(".")) children.push(entry.name);
        }
      } finally { directory.closeSync(); }
      children.sort();
      if (kind === "skill" && children.includes("SKILL.md")) {
        const file = readResource(join(path, "SKILL.md"), boundary);
        file.rootPath = canonical;
        append(file);
        return; // References are not independently discovered as skills.
      }
      if (depth >= RESOURCE_LIMITS.depth) { diagnostics.push({ path, message: "Resource depth limit exceeded" }); return; }
      for (const child of children) {
        try { visit(join(path, child), depth + 1); }
        catch (error) { diagnostics.push({ path: join(path, child), message: String(error) }); }
        if (entries >= RESOURCE_LIMITS.entries || totalBytes > RESOURCE_LIMITS.totalBytes || result.length >= RESOURCE_LIMITS.files) break;
      }
    };
    try { visit(root.path, 0); }
    catch (error) { diagnostics.push({ path: root.path, message: String(error) }); }
  }
  return result;
}

export function parseResourceMarkdown(raw: string) {
  const match = /^(\uFEFF?---\r?\n)([\s\S]*?)(^---[ \t]*(?:\r?\n|$))/mu.exec(raw);
  // Frontmatter must start at byte zero (apart from a BOM), never later in the body.
  if (!match || match.index !== 0) {
    if (/^\uFEFF?---\r?\n/u.test(raw)) throw new Error("Unterminated YAML frontmatter");
    return { fields: {} as Record<string, unknown>, body: raw.replace(/^\uFEFF/u, ""), frontmatter: undefined };
  }
  const yaml = match[2] ?? "";
  const document = parseDocument(yaml, { schema: "core", uniqueKeys: true, customTags: [], keepSourceTokens: true });
  if (document.errors.length || (document.contents !== null && !isMap(document.contents))) throw new Error("Invalid YAML frontmatter");
  // No alias expansion; no custom tags, executable constructors or YAML merge processing.
  const value: unknown = document.contents === null ? {} : document.toJS({ maxAliasCount: 0 });
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Frontmatter must be a YAML mapping");
  for (const warning of document.warnings) throw new Error(`Unsupported YAML: ${warning.message}`);
  return { fields: value as Record<string, unknown>, body: raw.slice(match[0].length), frontmatter: { match, document, yaml } };
}

/** Change only the value token for an existing scalar, preserving body, unrelated YAML and comments. */
export function setResourceDisabled(raw: string, disabled: boolean): string {
  const parsed = parseResourceMarkdown(raw);
  const fm = parsed.frontmatter;
  if (!fm) throw new Error("Skill frontmatter is missing");
  if (parsed.fields.disabled === disabled || (parsed.fields.disabled === undefined && !disabled)) return raw;
  const node = fm.document.get("disabled", true);
  const offset = (fm.match[1] ?? "").length;
  if (node !== undefined) {
    if (!isScalar(node) || !node.range) throw new Error("disabled must be a YAML scalar before it can be updated");
    return raw.slice(0, offset + node.range[0]) + String(disabled) + raw.slice(offset + node.range[1]);
  }
  const mapping = fm.document.contents;
  if (isMap(mapping) && mapping.flow) {
    if (!mapping.range) throw new Error("Cannot safely update flow frontmatter");
    const end = offset + mapping.range[1] - 1;
    if (raw[end] !== "}") throw new Error("Cannot safely locate flow frontmatter ending");
    return raw.slice(0, end) + `${mapping.items.length ? ", " : ""}disabled: ${disabled}` + raw.slice(end);
  }
  const newline = raw.includes("\r\n") ? "\r\n" : "\n";
  const end = offset + fm.yaml.length;
  return raw.slice(0, end) + (fm.yaml.endsWith("\n") || !fm.yaml ? "" : newline) + `disabled: ${disabled}${newline}` + raw.slice(end);
}
