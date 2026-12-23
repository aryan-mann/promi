import { describe, expect, it } from "vitest";
import { clipboardUploadFiles } from "./clipboard-uploads.js";

function clipboard(formats: Record<string, string>, files: File[] = []) {
  return { getData: (format: string) => formats[format] ?? "", files: files as unknown as FileList, items: [] as unknown as DataTransferItemList };
}

describe("clipboard uploads", () => {
  it("saves pasted CSV and spreadsheet text with its original line endings and quoting", async () => {
    const csv = 'item,count\r\n"oranges, large",42\r\n';
    const tsv = "item\tcount\nbananas\t7\n";
    for (const [format, text] of [["csv", csv], ["tsv", tsv]]) {
      const [file] = clipboardUploadFiles(clipboard({ "text/plain": text! }));
      expect(file?.name).toBe(`pasted-table.${format}`);
      expect(await file?.text()).toBe(text);
    }
  });

  it("honors explicit clipboard file and CSV formats, but leaves ordinary prose inline", async () => {
    const file = new File([Uint8Array.of(0, 255)], "pasted.bin");
    expect(clipboardUploadFiles(clipboard({ "text/plain": "unrelated" }, [file]))).toEqual([file]);
    expect(clipboardUploadFiles(clipboard({ "text/plain": "hello, ordinary prose\nHere is another line." }))).toEqual([]);
    const [oneRow] = clipboardUploadFiles(clipboard({ "text/csv": "one,two" }));
    expect(oneRow?.name).toBe("pasted-table.csv");
    expect(await oneRow?.text()).toBe("one,two");
  });
});
