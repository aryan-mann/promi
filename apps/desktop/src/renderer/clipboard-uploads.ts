import Papa from "papaparse";

const VISION_EXTENSIONS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };

/** Choose a format without rewriting clipboard text or interpreting cell content. */
export function tabularClipboardExtension(text: string): "csv" | "tsv" | undefined {
  const tabular = (delimiter: string, minimumRows: number): boolean => {
    if (!text.includes(delimiter) || (minimumRows > 1 && !/[\r\n]/u.test(text))) return false;
    const sample = text.slice(0, 32_768);
    const { data, errors } = Papa.parse<string[]>(sample, { delimiter, skipEmptyLines: "greedy", preview: 8 });
    // The last row of a bounded sample may be cut in the middle of a field.
    const rows = text.length > sample.length && data.length < 8 ? data.slice(0, -1) : data;
    const width = rows[0]?.length ?? 0;
    return width >= 2 && rows.length >= minimumRows && rows.every(row => row.length === width)
      && !errors.some(error => error.type === "Quotes" && (error.row ?? 0) < rows.length);
  };
  if (tabular("\t", 1)) return "tsv";
  if (tabular(",", 2)) return "csv";
  return undefined;
}

export function clipboardUploadFiles(clipboard: Pick<DataTransfer, "items" | "files" | "getData">): File[] {
  const files = clipboard.files.length ? Array.from(clipboard.files) : Array.from(clipboard.items)
    .filter(item => item.kind === "file").flatMap(item => { const file = item.getAsFile(); return file ? [file] : []; });
  if (files.length) return files.map(file => file.name ? file : new File([file], `pasted-file.${VISION_EXTENSIONS[file.type] ?? "bin"}`, { type: file.type }));
  const csv = clipboard.getData("text/csv");
  const tsv = clipboard.getData("text/tab-separated-values");
  const text = csv || tsv || clipboard.getData("text/plain");
  if (!text) return [];
  const extension = csv ? "csv" : tsv ? "tsv" : tabularClipboardExtension(text);
  return extension ? [new File([text], `pasted-table.${extension}`, { type: extension === "csv" ? "text/csv" : "text/tab-separated-values" })] : [];
}
