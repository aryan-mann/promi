import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import {
  canvasFileLimits,
  EMPTY_CANVAS_FILE_REVISION,
  type CanvasFileContent,
  type CanvasFileEntry,
  type CanvasFileList,
  type CanvasFileSaved,
  type CanvasFileTextEdit,
  type CanvasTextFileContent,
} from "@promi/protocol";

import { detectImageContentType } from "../../core/filesystem/local-images.js";
import {
  isBundledDocumentationFile,
  isProductDocumentationReference,
  PLUGIN_DOCUMENTATION_PREFIX,
  readPluginDocumentation,
  type PluginDocumentationLookup,
  resolveProductDocumentationPath,
} from "../../core/prompts/product-docs.js";
import type { TrustedDirectoryPolicy } from "../../core/filesystem/trusted-directories.js";

export const MAX_CANVAS_DIRECTORY_ENTRIES = 500;

/** List readable roots or one directory without allowing symlink escapes. */
export function listCanvasFiles(
  policy: TrustedDirectoryPolicy,
  input?: string,
  rootPaths?: readonly string[],
  offset = 0,
): CanvasFileList {
  const virtualRoots = new Set(rootPaths?.map((path) => realpathSync(path)) ?? []);
  if (!input && virtualRoots.size === 1) {
    return listCanvasFiles(policy, [...virtualRoots][0], rootPaths, offset);
  }
  if (!input) {
    const roots = rootPaths ? [...virtualRoots] : [...new Set(policy.listedRoots())];
    return {
      path: null,
      entries: roots.slice(offset, offset + MAX_CANVAS_DIRECTORY_ENTRIES).map((path) => ({
        name: basename(path) || path,
        path,
        kind: "directory",
      })),
      truncated: roots.length > offset + MAX_CANVAS_DIRECTORY_ENTRIES,
    };
  }

  const canonicalInput = realpathSync(policy.expandPath(input.trim()));
  const directory = virtualRoots.has(canonicalInput)
    ? canonicalInput
    : policy.resolveTrustedPath(canonicalInput);
  if (!statSync(directory).isDirectory()) throw new Error("Path is not a directory");
  const entries: CanvasFileEntry[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const requested = join(directory, entry.name);
    let path: string;
    try {
      path = policy.resolveTrustedPath(requested);
    } catch {
      continue;
    }
    const stats = statSync(path);
    if (!stats.isDirectory() && !stats.isFile()) continue;
    entries.push({
      name: entry.name,
      path,
      kind: stats.isDirectory() ? "directory" : "file",
      ...(stats.isFile() ? { size: stats.size } : {}),
    });
  }
  entries.sort((left, right) => {
    if (left.kind !== right.kind) return left.kind === "directory" ? -1 : 1;
    return left.name.localeCompare(right.name, undefined, { sensitivity: "base" });
  });
  return {
    path: directory,
    entries: entries.slice(offset, offset + MAX_CANVAS_DIRECTORY_ENTRIES),
    truncated: entries.length > offset + MAX_CANVAS_DIRECTORY_ENTRIES,
  };
}

/** Resolve one trusted path to the file-tree entry the canvas should open. */
export function resolveCanvasEntry(
  policy: TrustedDirectoryPolicy,
  input: string,
  additionalReadFiles: readonly string[] = [],
  pluginDocumentation?: PluginDocumentationLookup,
): CanvasFileEntry {
  try {
    if (input.trim().startsWith(PLUGIN_DOCUMENTATION_PREFIX)) {
      const path = input.trim(), content = readPluginDocumentation(path, pluginDocumentation);
      return { kind: "file", path, name: basename(path), size: Buffer.byteLength(content) };
    }
    return canvasEntry(readableCanvasFilePath(policy, input, additionalReadFiles));
  } catch (error) {
    throw friendlyPathError(error);
  }
}

/** Replace raw filesystem error codes with wording a person can act on. */
function friendlyPathError(error: unknown): unknown {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ENOENT" || code === "ENOTDIR") return new Error("Nothing exists at this path.");
  if (code === "EACCES" || code === "EPERM") return new Error("You don't have permission to open this path.");
  return error;
}

/** Rename one writable file-tree entry without moving it outside its current directory. */
export function renameCanvasEntry(
  policy: TrustedDirectoryPolicy,
  input: string,
  name: string,
): CanvasFileEntry {
  if (!name || name === "." || name === ".." || /[/\\\u0000]/.test(name)) {
    throw new Error("Invalid file name");
  }
  const source = mutableCanvasPath(policy, input);
  if (basename(source) === name) return canvasEntry(source);
  const parent = policy.resolveTrustedPath(dirname(source), "write");
  const destination = join(parent, name);
  if (existsSync(destination)) throw new Error("A file or folder with that name already exists");
  renameSync(source, destination);
  return canvasEntry(policy.resolveTrustedPath(destination, "write"));
}

/** Permanently remove one writable file-tree entry, including a non-empty directory. */
export function deleteCanvasEntry(
  policy: TrustedDirectoryPolicy,
  input: string,
): void {
  const path = mutableCanvasPath(policy, input);
  rmSync(path, { recursive: statSync(path).isDirectory(), force: false });
}

/** Classify a browser-previewable file or read a bounded UTF-8 text preview from a trusted file. */
export function readCanvasFile(
  policy: TrustedDirectoryPolicy,
  input: string,
  additionalReadFiles: readonly string[] = [],
  pluginDocumentation?: PluginDocumentationLookup,
): CanvasFileContent {
  if (input.trim().startsWith(PLUGIN_DOCUMENTATION_PREFIX)) {
    const path = input.trim(), content = readPluginDocumentation(path, pluginDocumentation);
    return { kind: "text", path, name: basename(path), content, size: Buffer.byteLength(content),
      writable: false, editable: false, truncated: false, revision: revision(Buffer.from(content)) };
  }
  const path = readableCanvasFilePath(policy, input, additionalReadFiles);
  const stats = statSync(path);
  if (!stats.isFile()) throw new Error("Path is not a file");

  // Limits follow the requested name, as the canvas does when it picks a table or text editor.
  const limits = canvasFileLimits(input);
  const bytesToRead = Math.min(stats.size, limits.readBytes);
  const bytes = Buffer.alloc(bytesToRead);
  const descriptor = openSync(path, "r");
  let bytesRead = 0;
  try {
    bytesRead = readSync(descriptor, bytes, 0, bytes.byteLength, 0);
  } finally {
    closeSync(descriptor);
  }
  const contentBytes = bytes.subarray(0, bytesRead);
  if (hasPdfHeader(contentBytes)) {
    return {
      kind: "pdf",
      name: basename(path),
      path,
      contentType: "application/pdf",
      size: stats.size,
      writable: isWritable(policy, path),
      revision: revision(contentBytes),
    };
  }
  const imageContentType = detectImageContentType(contentBytes.subarray(0, 32));
  if (imageContentType) {
    return {
      kind: "image",
      name: basename(path),
      path,
      contentType: imageContentType,
      size: stats.size,
      writable: isWritable(policy, path),
      revision: revision(contentBytes),
    };
  }
  if (contentBytes.includes(0)) throw new Error("File is not a text file");
  const truncated = stats.size > bytesRead;
  let content: string;
  try {
    // Keep a byte-order mark as text so saving the editor content writes the same bytes back.
    content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      truncated ? withoutPartialUtf8Tail(contentBytes) : contentBytes,
    );
  } catch {
    throw new Error("File is not valid UTF-8 text");
  }
  const writable = isWritable(policy, path);
  return {
    kind: "text",
    name: basename(path),
    path,
    content,
    size: stats.size,
    truncated,
    writable,
    editable: writable && !truncated && stats.size <= limits.editBytes,
    revision: revision(contentBytes),
  };
}

/** Replace a bounded UTF-8 text file after checking write access and its last-read revision. */
export function writeCanvasFile(
  policy: TrustedDirectoryPolicy,
  input: string,
  content: string,
  expectedRevision: string,
): CanvasTextFileContent {
  if (isProductDocumentationReference(input.trim())) throw new Error("Documentation is read-only");
  const path = expectedRevision === EMPTY_CANVAS_FILE_REVISION && isMissing(policy, input)
    ? createText(policy, input, content)
    : writeText(policy, input, editableText(policy, input, expectedRevision).path, content).path;
  const saved = readCanvasFile(policy, path);
  if (saved.kind !== "text") throw new Error("Saved file could not be read as text");
  return saved;
}

/**
 * Apply edits to a text file as last read, so a large file saves without sending or returning all
 * of its text. The same access and revision checks apply as for a full write.
 */
export function patchCanvasFile(
  policy: TrustedDirectoryPolicy,
  input: string,
  edits: readonly CanvasFileTextEdit[],
  expectedRevision: string,
  expectedLength: number,
): CanvasFileSaved {
  const current = editableText(policy, input, expectedRevision);
  const content = applyTextEdits(current.content, edits);
  if (content.length !== expectedLength) throw new Error("Edits do not match the file as it was read");
  const { path, bytes } = writeText(policy, input, current.path, content);
  return {
    name: basename(path),
    path,
    size: bytes.byteLength,
    writable: true,
    revision: revision(bytes),
  };
}

/** Splice edits, in order and not overlapping, into the text they were made against. */
export function applyTextEdits(text: string, edits: readonly CanvasFileTextEdit[]): string {
  const parts: string[] = [];
  let position = 0;
  for (const edit of edits) {
    if (edit.start < position || edit.end < edit.start || edit.end > text.length) {
      throw new Error("Edits must be in order, not overlap, and fit the file");
    }
    parts.push(text.slice(position, edit.start), edit.text);
    position = edit.end;
  }
  parts.push(text.slice(position));
  const result = parts.join("");
  // An edit that splits a character in two would otherwise be written as a replacement character.
  if (!result.isWellFormed()) throw new Error("Edits must not split a character");
  return result;
}

function editableText(
  policy: TrustedDirectoryPolicy,
  input: string,
  expectedRevision: string,
): CanvasTextFileContent {
  const current = readCanvasFile(policy, input);
  if (current.kind !== "text") throw new Error("Only text files can be edited");
  if (!current.writable) throw new Error("File is read only");
  const { editBytes } = canvasFileLimits(input);
  if (!current.editable) throw new Error(`Files larger than ${megabytes(editBytes)} cannot be edited`);
  if (current.revision !== expectedRevision) {
    throw new Error("File changed since it was opened. Discard or copy your changes, then refresh.");
  }
  return current;
}

function isMissing(policy: TrustedDirectoryPolicy, input: string): boolean {
  try { readCanvasFile(policy, input); return false; } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" || /ENOENT|no such file/i.test(String(error))) return true;
    throw error;
  }
}

/** A file that does not exist yet reads as empty text; saving it creates the file and its folders. */
function createText(policy: TrustedDirectoryPolicy, input: string, content: string): string {
  const bytes = textBytes(input, content);
  const path = policy.resolveWritablePath(input);
  mkdirSync(dirname(path), { recursive: true });
  // Never replace a file that appeared in the meantime.
  writeFileSync(path, bytes, { flag: "wx" });
  return path;
}

function textBytes(input: string, content: string): Buffer {
  const { editBytes } = canvasFileLimits(input);
  const bytes = Buffer.from(content, "utf8");
  if (bytes.byteLength > editBytes) {
    throw new Error(`Files larger than ${megabytes(editBytes)} cannot be saved`);
  }
  if (bytes.includes(0)) throw new Error("File content must be UTF-8 text");
  return bytes;
}

function writeText(
  policy: TrustedDirectoryPolicy,
  input: string,
  currentPath: string,
  content: string,
): { path: string; bytes: Buffer } {
  const bytes = textBytes(input, content);
  const path = policy.resolveTrustedPath(currentPath, "write");
  writeFileSync(path, bytes);
  return { path, bytes };
}

function megabytes(bytes: number): string {
  return `${bytes / (1024 * 1024)} MB`;
}

/** Drop a multi-byte character that the preview bound cut in half. */
function withoutPartialUtf8Tail(bytes: Uint8Array): Uint8Array {
  let start = bytes.length;
  while (start > 0 && start > bytes.length - 4 && ((bytes[start - 1] ?? 0) & 0xc0) === 0x80) start -= 1;
  if (start === 0) return bytes;
  const lead = bytes[start - 1] ?? 0;
  const width = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
  return width > bytes.length - start + 1 ? bytes.subarray(0, start - 1) : bytes;
}

function hasPdfHeader(bytes: Uint8Array): boolean {
  const header = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return header.subarray(0, 5).equals(Buffer.from("%PDF-"));
}

function canvasEntry(path: string): CanvasFileEntry {
  const stats = statSync(path);
  if (!stats.isDirectory() && !stats.isFile()) throw new Error("Unsupported file type");
  return {
    name: basename(path),
    path,
    kind: stats.isDirectory() ? "directory" : "file",
    ...(stats.isFile() ? { size: stats.size } : {}),
  };
}

function readableCanvasFilePath(
  policy: TrustedDirectoryPolicy,
  input: string,
  additionalReadFiles: readonly string[],
): string {
  // Existing promi:// documentation pages are bundled, read-only and open in any chat.
  if (isProductDocumentationReference(input.trim())) return resolveProductDocumentationPath(input.trim());
  const requested = policy.expandPath(input.trim());
  const canonicalInput = realpathSync(requested);
  policy.assertUploadRead?.(resolve(requested), canonicalInput);
  return additionalReadFiles.some((file) => canonicalPath(file) === canonicalInput) ||
      isBundledDocumentationFile(canonicalInput)
    ? canonicalInput
    : policy.resolveTrustedPath(canonicalInput);
}

function mutableCanvasPath(policy: TrustedDirectoryPolicy, input: string): string {
  const path = policy.resolveTrustedPath(input, "write");
  if (policy.writeRoots().some((root) => realpathSync(root) === path)) {
    throw new Error("This top-level folder cannot be renamed or deleted");
  }
  return path;
}

function isWritable(policy: TrustedDirectoryPolicy, path: string): boolean {
  try {
    policy.resolveTrustedPath(path, "write");
    return true;
  } catch {
    return false;
  }
}

function canonicalPath(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

function revision(content: Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}
