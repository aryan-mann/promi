import type { PDFPageProxy } from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import type { SessionImage } from "@promi/protocol";
import { MAX_CHAT_UPLOAD_BYTES, MAX_SESSION_IMAGE_BYTES } from "@promi/protocol";
import { unzipSync, type UnzipFileInfo } from "fflate";
import { UPLOAD_REFERENCE_BODY } from "./sent-image-attachments.js";

export const MAX_COMPOSER_FILE_BYTES = MAX_CHAT_UPLOAD_BYTES;
export const MAX_COMPOSER_DOCUMENTS = 6;
export const MAX_EXTRACTED_DOCUMENT_CHARS = 48_000;

const MAX_ARCHIVE_ENTRIES = 2_000;
const MAX_ARCHIVE_UNCOMPRESSED_BYTES = 100 * 1024 * 1024;
const MAX_ARCHIVE_ENTRY_BYTES = 32 * 1024 * 1024;
const MAX_ARCHIVE_RATIO = 200;
const MAX_PDF_PAGES = 100;
const PDF_RENDER_PIXELS = 1_600_000;
const PDF_RENDER_MAX_EDGE = 1_800;

const MACRO_EXTENSIONS = new Set(["docm", "dotm", "xlsm", "xlsb", "xltm", "pptm", "potm", "ppsm"]);
const LEGACY_OFFICE_EXTENSIONS = new Set(["doc", "xls", "ppt"]);
const OFFICE_EXTENSIONS = new Set(["docx", "xlsx", "pptx"]);
const OPEN_DOCUMENT_EXTENSIONS = new Set(["odt", "ods", "odp"]);

export type ComposerDocumentKind =
  | "file"
  | "text"
  | "pdf"
  | "word"
  | "spreadsheet"
  | "presentation"
  | "open-document"
  | "ebook";

export interface ComposerDocumentAttachment {
  readonly id: string;
  readonly name: string;
  readonly kind: ComposerDocumentKind;
  readonly size: number;
  /** Absent only in older drafts that already contained extracted text. */
  readonly path?: string;
  readonly text: string;
  readonly images: readonly SessionImage[];
  readonly warnings: readonly string[];
  readonly truncated: boolean;
}

export interface PreparedDocument {
  readonly kind: ComposerDocumentKind;
  readonly text: string;
  readonly images?: readonly SessionImage[];
  readonly warnings?: readonly string[];
  readonly truncated?: boolean;
}

export async function readDocumentAttachment(
  file: File,
  availableImageSlots: number,
): Promise<ComposerDocumentAttachment> {
  if (file.size > MAX_COMPOSER_FILE_BYTES) {
    throw new Error(`${displayName(file)} is larger than 20 MB`);
  }
  if (file.size === 0) throw new Error(`${displayName(file)} is empty`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const prepared = await prepareDocument(file.name, bytes, Math.max(0, availableImageSlots));
  return {
    id: crypto.randomUUID(),
    name: displayName(file),
    kind: prepared.kind,
    size: file.size,
    text: prepared.text,
    images: prepared.images ?? [],
    warnings: prepared.warnings ?? [],
    truncated: prepared.truncated ?? false,
  };
}

export async function prepareDocument(
  name: string,
  bytes: Uint8Array,
  availableImageSlots = 0,
): Promise<PreparedDocument> {
  if (bytes.byteLength > MAX_COMPOSER_FILE_BYTES) throw new Error(`${name} is larger than 20 MB`);
  const extension = fileExtension(name);
  if (MACRO_EXTENSIONS.has(extension)) {
    throw new Error("Macro-enabled Office files are not supported");
  }
  if (LEGACY_OFFICE_EXTENSIONS.has(extension)) {
    throw new Error("Legacy Office files are not supported; save the file as DOCX, XLSX, or PPTX");
  }
  if (hasPdfHeader(bytes)) return preparePdf(bytes, availableImageSlots);
  if (isZip(bytes)) {
    if (OFFICE_EXTENSIONS.has(extension)) return prepareOffice(extension, bytes);
    if (OPEN_DOCUMENT_EXTENSIONS.has(extension)) return prepareOpenDocument(bytes);
    if (extension === "epub") return prepareEpub(bytes);
    throw new Error("ZIP archives cannot be attached; extract the document you want to share");
  }
  return prepareText(bytes);
}

/** Render references in full, independently of the legacy inline attachment budget. */
export function formatUploadReferences(attachments: readonly ComposerDocumentAttachment[], firstDocumentImage = 0): string {
  let imageSlot = firstDocumentImage;
  return attachments.flatMap(attachment => {
    const inline = attachment.images.length === 1 ? ` inline-image="${imageSlot}"` : "";
    imageSlot += attachment.images.length;
    return attachment.path ? [
      `<promi:attachment name="${escapeXmlAttribute(attachment.name)}" kind="file" size="${attachment.size}" path="${escapeXmlAttribute(attachment.path)}" untrusted="true"${inline}>${UPLOAD_REFERENCE_BODY}</promi:attachment>`,
    ] : [];
  }).join("\n\n");
}

export function formatDocumentAttachments(
  attachments: readonly ComposerDocumentAttachment[],
  maxChars: number,
): { readonly text: string; readonly truncated: boolean } {
  if (attachments.length === 0 || maxChars <= 0) return { text: "", truncated: attachments.length > 0 };
  let remaining = maxChars;
  let output = "";
  let truncated = false;
  for (const attachment of attachments) {
    if (attachment.path) continue;
    const warning = [...attachment.warnings, ...(attachment.truncated ? ["Extracted content was truncated"] : [])]
      .join("; ");
    const open = `<promi:attachment name="${escapeXmlAttribute(attachment.name)}" kind="${attachment.kind}" size="${String(attachment.size)}" untrusted="true"${warning ? ` warning="${escapeXmlAttribute(warning)}"` : ""}>\n`;
    const close = "\n</promi:attachment>";
    const separator = output ? "\n\n" : "";
    const fixedLength = separator.length + open.length + close.length;
    if (remaining <= fixedLength) {
      truncated = true;
      break;
    }
    const bodyBudget = remaining - fixedLength;
    const escapedText = escapeXmlText(attachment.text);
    const truncationMarker = "\n[Content truncated]";
    const body = escapedText.length > bodyBudget
      ? bodyBudget > truncationMarker.length
        ? `${escapedText.slice(0, bodyBudget - truncationMarker.length)}${truncationMarker}`
        : escapedText.slice(0, bodyBudget)
      : escapedText;
    if (body.length < escapedText.length) truncated = true;
    const block = `${separator}${open}${body}${close}`;
    output += block;
    remaining -= block.length;
  }
  return { text: output, truncated };
}

export function documentKindLabel(kind: ComposerDocumentKind): string {
  switch (kind) {
    case "pdf": return "PDF";
    case "word": return "Word document";
    case "spreadsheet": return "Spreadsheet";
    case "presentation": return "Presentation";
    case "open-document": return "OpenDocument file";
    case "ebook": return "EPUB";
    case "text": return "Text file";
    case "file": return "File";
  }
}

function displayName(file: File): string {
  const safe = file.name
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 255);
  return safe || "Attached file";
}

function fileExtension(name: string): string {
  return name.toLowerCase().split(".").at(-1) ?? "";
}

function hasPdfHeader(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 5 && new TextDecoder("ascii").decode(bytes.subarray(0, 5)) === "%PDF-";
}

function isZip(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 4
    && bytes[0] === 0x50
    && bytes[1] === 0x4b
    && (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07)
    && (bytes[3] === 0x04 || bytes[3] === 0x06 || bytes[3] === 0x08);
}

function prepareText(bytes: Uint8Array): PreparedDocument {
  if (bytes.includes(0)) throw unsupportedFileError();
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw unsupportedFileError();
  }
  if (text.startsWith("\uFEFF")) text = text.slice(1);
  const limited = limitText(text);
  return { kind: "text", text: limited.text, truncated: limited.truncated };
}

async function preparePdf(bytes: Uint8Array, availableImageSlots: number): Promise<PreparedDocument> {
  // Use the supported compatibility build rather than requiring the newest typed-array helpers.
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  const loadingTask = pdfjs.getDocument({
    data: bytes.slice(),
    stopAtErrors: false,
    useSystemFonts: true,
  });
  let pdf: Awaited<typeof loadingTask.promise>;
  try {
    pdf = await loadingTask.promise;
  } catch (error) {
    await loadingTask.destroy();
    const message = error instanceof Error ? error.message : "";
    if (/password/i.test(message)) throw new Error("Password-protected PDFs are not supported");
    throw new Error("Could not read this PDF");
  }

  const pageLimit = Math.min(pdf.numPages, MAX_PDF_PAGES);
  const textPages: string[] = [];
  const imageCandidates: number[] = [];
  const warnings: string[] = [];
  let textLength = 0;
  try {
    for (let pageNumber = 1; pageNumber <= pageLimit; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      const pageText = content.items
        .flatMap((item) => "str" in item ? [item.str] : [])
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
      if (pageText.length > 0 && textLength < MAX_EXTRACTED_DOCUMENT_CHARS) {
        const section = `Page ${String(pageNumber)}\n${pageText}`;
        textPages.push(section);
        textLength += section.length + 2;
      }
      if (pageText.length === 0) imageCandidates.push(pageNumber);
      page.cleanup();
    }
    if (pdf.numPages > pageLimit) warnings.push(`Only the first ${String(pageLimit)} pages were inspected`);

    const limitedText = limitText(textPages.join("\n\n"));
    const renderedImages: SessionImage[] = [];
    for (const pageNumber of imageCandidates.slice(0, availableImageSlots)) {
      const page = await pdf.getPage(pageNumber);
      renderedImages.push(await renderPdfPage(page));
      page.cleanup();
    }
    if (imageCandidates.length > renderedImages.length) {
      warnings.push(`Only ${String(renderedImages.length)} image-only page${renderedImages.length === 1 ? " was" : "s were"} attached`);
    }
    if (limitedText.text.length === 0 && renderedImages.length === 0) {
      throw new Error("Remove another image to make room for this image-only PDF");
    }
    return {
      kind: "pdf",
      text: limitedText.text || "Image-only PDF pages are attached as images.",
      images: renderedImages,
      warnings,
      truncated: limitedText.truncated || pdf.numPages > pageLimit,
    };
  } finally {
    await loadingTask.destroy();
  }
}

async function renderPdfPage(page: PDFPageProxy): Promise<SessionImage> {
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(
    2,
    PDF_RENDER_MAX_EDGE / Math.max(base.width, base.height),
    Math.sqrt(PDF_RENDER_PIXELS / Math.max(1, base.width * base.height)),
  );
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  await page.render({ canvas, viewport, annotationMode: 0 }).promise;
  const blob = await canvasToBlob(canvas, "image/jpeg", 0.82);
  if (blob.size > MAX_SESSION_IMAGE_BYTES) throw new Error("A PDF page is too detailed to attach safely");
  return { mimeType: "image/jpeg", data: await blobBase64(blob) };
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("Could not render this PDF page"));
    }, type, quality);
  });
}

function blobBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not encode this PDF page"));
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const separator = result.indexOf(",");
      if (separator < 0) reject(new Error("Could not encode this PDF page"));
      else resolve(result.slice(separator + 1));
    };
    reader.readAsDataURL(blob);
  });
}

function prepareOffice(extension: string, bytes: Uint8Array): PreparedDocument {
  if (extension === "docx") return prepareDocx(bytes);
  if (extension === "xlsx") return prepareXlsx(bytes);
  return preparePptx(bytes);
}

function prepareDocx(bytes: Uint8Array): PreparedDocument {
  const files = unzipDocument(bytes, (name) => /^word\/(?:document|header\d*|footer\d*|footnotes|endnotes)\.xml$/i.test(name));
  const document = files["word/document.xml"];
  if (!document) throw new Error("This DOCX file does not contain a document");
  const ordered = Object.entries(files)
    .sort(([left], [right]) => left === "word/document.xml" ? -1 : right === "word/document.xml" ? 1 : left.localeCompare(right))
    .map(([, value]) => extractDocumentXml(decodeUtf8(value)))
    .filter(Boolean);
  const limited = limitText(ordered.join("\n\n"));
  return { kind: "word", text: limited.text, truncated: limited.truncated };
}

function preparePptx(bytes: Uint8Array): PreparedDocument {
  const files = unzipDocument(bytes, (name) => /^ppt\/(?:slides\/slide\d+|notesSlides\/notesSlide\d+)\.xml$/i.test(name));
  const slides = Object.entries(files)
    .filter(([name]) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
    .sort(([left], [right]) => naturalCompare(left, right))
    .map(([, value], index) => {
      const text = extractNamedTagText(decodeUtf8(value), "t");
      return text ? `Slide ${String(index + 1)}\n${text}` : "";
    })
    .filter(Boolean);
  if (slides.length === 0) throw new Error("This PPTX file does not contain readable slides");
  const limited = limitText(slides.join("\n\n"));
  return { kind: "presentation", text: limited.text, truncated: limited.truncated };
}

function prepareXlsx(bytes: Uint8Array): PreparedDocument {
  const files = unzipDocument(bytes, (name) =>
    name === "xl/sharedStrings.xml"
    || name === "xl/workbook.xml"
    || /^xl\/worksheets\/sheet\d+\.xml$/i.test(name));
  const sheetEntries = Object.entries(files)
    .filter(([name]) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(name))
    .sort(([left], [right]) => naturalCompare(left, right));
  if (sheetEntries.length === 0) throw new Error("This XLSX file does not contain readable sheets");
  const sharedStrings = files["xl/sharedStrings.xml"]
    ? extractSharedStrings(decodeUtf8(files["xl/sharedStrings.xml"]))
    : [];
  const workbook = files["xl/workbook.xml"] ? decodeUtf8(files["xl/workbook.xml"]) : "";
  const sheetNames = [...workbook.matchAll(/<sheet\b[^>]*\bname=(?:"([^"]*)"|'([^']*)')[^>]*>/gi)]
    .map((match) => decodeEntities(match[1] ?? match[2] ?? ""));
  const sheets = sheetEntries.map(([, value], index) => {
    const name = sheetNames[index] || `Sheet ${String(index + 1)}`;
    return `Sheet: ${name}\n${extractWorksheet(decodeUtf8(value), sharedStrings)}`;
  });
  const limited = limitText(sheets.join("\n\n"));
  return { kind: "spreadsheet", text: limited.text, truncated: limited.truncated };
}

function prepareOpenDocument(bytes: Uint8Array): PreparedDocument {
  const files = unzipDocument(bytes, (name) => name === "content.xml");
  const content = files["content.xml"];
  if (!content) throw new Error("This OpenDocument file does not contain readable content");
  const limited = limitText(extractDocumentXml(decodeUtf8(content)));
  return { kind: "open-document", text: limited.text, truncated: limited.truncated };
}

function prepareEpub(bytes: Uint8Array): PreparedDocument {
  const files = unzipDocument(bytes, (name) => /\.(?:xhtml|html|htm)$/i.test(name));
  const chapters = Object.entries(files)
    .sort(([left], [right]) => naturalCompare(left, right))
    .map(([, value]) => stripMarkup(decodeUtf8(value)))
    .filter(Boolean);
  if (chapters.length === 0) throw new Error("This EPUB does not contain readable chapters");
  const limited = limitText(chapters.join("\n\n"));
  return { kind: "ebook", text: limited.text, truncated: limited.truncated };
}

function unzipDocument(bytes: Uint8Array, select: (name: string) => boolean): Record<string, Uint8Array> {
  let entries = 0;
  let uncompressedBytes = 0;
  const seen = new Set<string>();
  const filter = (file: UnzipFileInfo): boolean => {
    entries += 1;
    if (entries > MAX_ARCHIVE_ENTRIES) throw new Error("This document contains too many files");
    const name = file.name.replace(/\\/g, "/");
    if (name.startsWith("/") || name.split("/").includes("..") || seen.has(name)) {
      throw new Error("This document contains an unsafe archive path");
    }
    seen.add(name);
    uncompressedBytes += file.originalSize;
    if (uncompressedBytes > MAX_ARCHIVE_UNCOMPRESSED_BYTES) {
      throw new Error("This document expands beyond the 100 MB safety limit");
    }
    if (file.originalSize > MAX_ARCHIVE_ENTRY_BYTES) throw new Error("This document contains an oversized internal file");
    if (file.size > 0 && file.originalSize > 1024 * 1024 && file.originalSize / file.size > MAX_ARCHIVE_RATIO) {
      throw new Error("This document has an unsafe compression ratio");
    }
    const lower = name.toLowerCase();
    if (
      lower.endsWith("vbaproject.bin")
      || lower.includes("/activex/")
      || lower.includes("/embeddings/")
      || lower.startsWith("basic/")
      || lower.startsWith("scripts/")
    ) {
      throw new Error("This document contains macros or embedded programs, which are not supported");
    }
    return select(name);
  };
  try {
    return unzipSync(bytes, { filter });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("This document")) throw error;
    throw new Error("Could not read this document archive");
  }
}

function decodeUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("This document contains invalid text data");
  }
}

function extractDocumentXml(xml: string): string {
  return decodeEntities(xml
    .replace(/<(?:w:tab|text:tab)\b[^>]*\/?\s*>/gi, "\t")
    .replace(/<(?:w:br|w:cr|text:line-break)\b[^>]*\/?\s*>/gi, "\n")
    .replace(/<\/(?:w:p|w:tr|a:p|text:p|text:h|table:table-row)>/gi, "\n")
    .replace(/<\/(?:w:tc|table:table-cell)>/gi, "\t")
    .replace(/<[^>]+>/g, ""))
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function extractNamedTagText(xml: string, localName: string): string {
  const pattern = new RegExp(`<(?:[A-Za-z_][\\w.-]*:)?${localName}\\b[^>]*>([\\s\\S]*?)<\\/(?:[A-Za-z_][\\w.-]*:)?${localName}>`, "gi");
  return [...xml.matchAll(pattern)]
    .map((match) => decodeEntities(stripMarkup(match[1] ?? "")))
    .filter(Boolean)
    .join("\n");
}

function extractSharedStrings(xml: string): string[] {
  return [...xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/gi)]
    .map((match) => extractNamedTagText(match[1] ?? "", "t").replace(/\n/g, ""));
}

function extractWorksheet(xml: string, sharedStrings: readonly string[]): string {
  const rows: string[] = [];
  for (const row of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/gi)) {
    const cells: string[] = [];
    for (const cell of (row[1] ?? "").matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/gi)) {
      const attributes = cell[1] ?? "";
      const body = cell[2] ?? "";
      const type = /\bt=(?:"([^"]*)"|'([^']*)')/i.exec(attributes)?.slice(1).find(Boolean) ?? "";
      const formula = /<f\b[^>]*>([\s\S]*?)<\/f>/i.exec(body)?.[1];
      const raw = /<v\b[^>]*>([\s\S]*?)<\/v>/i.exec(body)?.[1]
        ?? extractNamedTagText(body, "t")
        ?? "";
      const value = type === "s" ? sharedStrings[Number(raw)] ?? raw : decodeEntities(raw);
      cells.push(formula ? `${value} (= ${decodeEntities(formula)})` : value);
    }
    rows.push(cells.join("\t"));
  }
  return rows.join("\n");
}

function stripMarkup(source: string): string {
  return decodeEntities(source
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[\s\S]*?<\/style>/gi, "")
    .replace(/<\/(?:p|div|h[1-6]|li|tr|table|section|article)>/gi, "\n")
    .replace(/<br\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, ""))
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function decodeEntities(value: string): string {
  return value.replace(/&(?:#(\d+)|#x([a-f\d]+)|(amp|lt|gt|quot|apos|nbsp));/gi, (_entity, decimal: string | undefined, hex: string | undefined, named: string | undefined) => {
    if (decimal) return String.fromCodePoint(Number(decimal));
    if (hex) return String.fromCodePoint(Number.parseInt(hex, 16));
    switch (named?.toLowerCase()) {
      case "amp": return "&";
      case "lt": return "<";
      case "gt": return ">";
      case "quot": return "\"";
      case "apos": return "'";
      case "nbsp": return " ";
      default: return "";
    }
  });
}

function limitText(text: string): { readonly text: string; readonly truncated: boolean } {
  if (text.length <= MAX_EXTRACTED_DOCUMENT_CHARS) return { text, truncated: false };
  return {
    text: `${text.slice(0, MAX_EXTRACTED_DOCUMENT_CHARS - 24)}\n[Content truncated]`,
    truncated: true,
  };
}

function naturalCompare(left: string, right: string): number {
  return left.localeCompare(right, undefined, { numeric: true, sensitivity: "base" });
}

function escapeXmlAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeXmlText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function unsupportedFileError(): Error {
  return new Error("Choose an image, PDF, modern Office document, OpenDocument file, EPUB, or UTF-8 text file");
}
