import { readResource } from "../chats/resource-files.js";
import { existsSync, realpathSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isAbsolute, relative, resolve } from "node:path";

export const PRODUCT_DOCUMENTATION_SCHEME = "promi://";
export const PLUGIN_DOCUMENTATION_PREFIX = "promi://plugin/";
export type PluginDocumentationLookup = (id: string) => string | undefined;

/** Route every promi: reference through the virtual resolver, including malformed ones. */
export function isProductDocumentationReference(path: string): boolean {
  return path.slice(0, "promi:".length).toLowerCase() === "promi:";
}

/** Resolve one read-only virtual Markdown (or bundled HTML page) path inside its documentation root. */
export function resolveProductDocumentationPath(
  uri: string,
  root = bundledProductDocumentationRoot(),
  developmentRoot?: string,
): string {
  const segments = documentationSegments(uri);
  // Plugin pages are private to the virtual reader, never physical file grants.
  if (segments[0] === "plugin") throw new Error("Plugin documentation requires a discovered plugin");
  const isDevelopmentPage = segments[0] === "dev";
  const documentationRoot = isDevelopmentPage ? developmentRoot ?? bundledDevelopmentDocumentationRoot() : root;
  return resolveContainedDocumentationPath(uri, documentationRoot, isDevelopmentPage ? segments.slice(1) : segments);
}

function documentationSegments(uri: string) {
  if (!uri.startsWith(PRODUCT_DOCUMENTATION_SCHEME)) {
    throw new Error(`Product documentation paths must start with ${PRODUCT_DOCUMENTATION_SCHEME}`);
  }

  const path = uri.slice(PRODUCT_DOCUMENTATION_SCHEME.length);
  if (
    path.length === 0 ||
    path.length > 512 ||
    path.startsWith("/") ||
    path.endsWith("/") ||
    path.includes("\\") ||
    path.includes("?") ||
    path.includes("#") ||
    path.includes("%") ||
    path.includes("\0")
  ) {
    throw new Error(`Invalid product documentation path: ${uri}`);
  }

  const segments = path.split("/");
  if (
    segments.some(
      (segment) =>
        segment.length === 0 ||
        segment === "." ||
        segment === ".." ||
        !/^[a-z0-9][a-z0-9._-]*$/u.test(segment),
    ) ||
    !(path.endsWith(".md") || path.endsWith(".html"))
  ) {
    throw new Error(`Invalid product documentation path: ${uri}`);
  }

  return segments;
}

/** Only the discovered package's canonical docs directory, not its code, skills or siblings.
 * Keep the checked bytes: handing a physical path back to a second reader would reopen it. */
export function readPluginDocumentation(uri: string, lookup?: PluginDocumentationLookup): string {
  const [namespace, id, ...page] = documentationSegments(uri);
  if (namespace !== "plugin" || !id || !page.length || !uri.endsWith(".md")) throw new Error("Invalid plugin documentation address");
  const root = lookup?.(id);
  if (!root) throw new Error(`No documentation for plugin ${id}`);
  const read = (path: string) => {
    const file = readResource(path, root, { requireUnlinked: true });
    if (file.raw.includes("\0") || !file.raw.trim() || Buffer.byteLength(file.raw) > 48 * 1024 || file.raw.split("\n").length > 2000) {
      throw new Error("Invalid Markdown page");
    }
    return file.raw;
  };
  try {
    const index = read(resolve(root, "index.md"));
    return page.length === 1 && page[0] === "index.md" ? index : read(resolve(root, ...page));
  } catch {
    throw new Error(`Missing or invalid plugin documentation: ${uri}`);
  }
}

function resolveContainedDocumentationPath(
  uri: string,
  root: string,
  segments: readonly string[],
): string {
  const canonicalRoot = realpathSync(root);
  if (!statSync(canonicalRoot).isDirectory()) {
    throw new Error("Product documentation root is not a directory");
  }

  const candidate = resolve(canonicalRoot, ...segments);
  let canonicalCandidate: string;
  try {
    canonicalCandidate = realpathSync(candidate);
  } catch {
    throw new Error(`Unknown product documentation page: ${uri}`);
  }
  const fromRoot = relative(canonicalRoot, canonicalCandidate);
  if (!fromRoot || fromRoot.startsWith("..") || isAbsolute(fromRoot)) {
    throw new Error(`Product documentation path escapes its bundled root: ${uri}`);
  }
  if (!statSync(canonicalCandidate).isFile()) {
    throw new Error(`Unknown product documentation page: ${uri}`);
  }
  return canonicalCandidate;
}

/** Whether a canonical path is a file inside the bundled documentation, which anyone may read. */
export function isBundledDocumentationFile(canonicalPath: string): boolean {
  const roots: string[] = [];
  for (const root of [bundledProductDocumentationRoot, bundledDevelopmentDocumentationRoot]) {
    try {
      roots.push(realpathSync(root()));
    } catch {
      // A missing root holds nothing to read.
    }
  }
  return roots.some((root) => {
    const fromRoot = relative(root, canonicalPath);
    return !!fromRoot && !fromRoot.startsWith("..") && !isAbsolute(fromRoot);
  });
}

/** Support source execution and built distributions without consulting arbitrary install docs. */
export function bundledProductDocumentationRoot(moduleUrl = import.meta.url): string {
  const candidates = [
    fileURLToPath(new URL("./product-docs/", moduleUrl)),
    fileURLToPath(new URL("../product-docs/", moduleUrl)),
    fileURLToPath(new URL("../../../product-docs/", moduleUrl)),
  ];
  const root = candidates.find((candidate) => existsSync(candidate));
  if (!root) throw new Error("Bundled Promi product documentation is unavailable");
  return root;
}

/** Map docs/development in a checkout and product-docs/dev in a built distribution. */
export function bundledDevelopmentDocumentationRoot(moduleUrl = import.meta.url): string {
  const candidates = [
    fileURLToPath(new URL("./product-docs/dev/", moduleUrl)),
    fileURLToPath(new URL("../../../docs/development/", moduleUrl)),
    fileURLToPath(new URL("../../../../../docs/development/", moduleUrl)),
  ];
  const root = candidates.find((candidate) => existsSync(candidate));
  if (!root) throw new Error("Bundled Promi development documentation is unavailable");
  return root;
}
