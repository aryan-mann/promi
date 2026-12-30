const HTML_FILE_EXTENSION = /\.html?$/i;
const MARKDOWN_FILE_EXTENSION = /\.(?:md|markdown)$/i;
const APP_FILE_EXTENSION = /\.[jt]sx$/i;
const SVG_FILE_EXTENSION = /\.svg$/i;

export type DocumentPreviewKind = "html" | "markdown" | "svg" | "app" | "design";
export type DocumentView = "edit" | "preview";

const DOCUMENT_VIEW_STORAGE_PREFIX = "promi-canvas-document-view";

/** Scripts may run, but the missing same-origin permission isolates them from the host app. */
export const HTML_PREVIEW_SANDBOX = "allow-scripts";

export function documentPreviewKind(path: string): DocumentPreviewKind | undefined {
  if (HTML_FILE_EXTENSION.test(path)) return "html";
  if (MARKDOWN_FILE_EXTENSION.test(path)) return "markdown";
  if (/\.artifact\.tsx$/i.test(path)) return "design";
  if (APP_FILE_EXTENSION.test(path)) return "app";
  if (SVG_FILE_EXTENSION.test(path)) return "svg";
  return undefined;
}

/** Pages and images read as what they show; their source is one click away in edit mode. */
const PREVIEW_FIRST: ReadonlySet<DocumentPreviewKind> = new Set(["html", "svg", "app", "design"]);

export function initialDocumentView(
  kind: DocumentPreviewKind | undefined,
  editable: boolean,
  stored: string | null = null,
): DocumentView {
  if (!kind) return "edit";
  if (stored === "edit" || stored === "preview") return stored;
  return editable && !PREVIEW_FIRST.has(kind) ? "edit" : "preview";
}

export function documentViewStorageKey(kind: DocumentPreviewKind): string {
  return `${DOCUMENT_VIEW_STORAGE_PREFIX}:${kind}`;
}
