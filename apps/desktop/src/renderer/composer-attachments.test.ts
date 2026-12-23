import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";

import {
  MAX_EXTRACTED_DOCUMENT_CHARS,
  formatDocumentAttachments,
  formatUploadReferences,
  prepareDocument,
  type ComposerDocumentAttachment,
} from "./composer-attachments.js";

function archive(files: Record<string, string | Uint8Array>): Uint8Array {
  return zipSync(Object.fromEntries(
    Object.entries(files).map(([name, value]) => [
      name,
      typeof value === "string" ? strToU8(value) : value,
    ]),
  ));
}

describe("composer document attachments", () => {
  it("sends a complete escaped reference, never the uploaded document text", () => {
    const file: ComposerDocumentAttachment = { id: "one", path: '/profile/uploads/2026-12-06/A & B.csv', name: 'A & B.csv', size: 50, kind: "file", text: "DO NOT INLINE", truncated: false, warnings: [], images: [] };
    const reference = formatUploadReferences([file]);
    expect(reference).toContain('path="/profile/uploads/2026-12-06/A &amp; B.csv"');
    expect(reference).toContain('untrusted="true"');
    expect(reference).not.toContain("DO NOT INLINE");
    expect(formatDocumentAttachments([file], 1000)).toEqual({ text: "", truncated: false });
  });

  it("accepts arbitrary UTF-8 text and truncates it to the extraction budget", async () => {
    await expect(prepareDocument("notes.yaml", strToU8("name: Promi\n"))).resolves.toEqual({
      kind: "text",
      text: "name: Promi\n",
      truncated: false,
    });
    const large = await prepareDocument(
      "large.txt",
      strToU8("x".repeat(MAX_EXTRACTED_DOCUMENT_CHARS + 100)),
    );
    expect(large.kind).toBe("text");
    expect(large.text).toHaveLength(MAX_EXTRACTED_DOCUMENT_CHARS - 4);
    expect(large.text.endsWith("[Content truncated]")).toBe(true);
    expect(large.truncated).toBe(true);
  });

  it("extracts common modern document containers without executing content", async () => {
    const docx = archive({
      "word/document.xml": "<w:document><w:body><w:p><w:r><w:t>Hello</w:t></w:r></w:p><w:p><w:r><w:t>world</w:t></w:r></w:p></w:body></w:document>",
    });
    const pptx = archive({
      "ppt/slides/slide1.xml": "<p:sld><a:t>Quarterly plan</a:t><a:t>Ship safely</a:t></p:sld>",
    });
    const xlsx = archive({
      "xl/workbook.xml": "<workbook><sheets><sheet name=\"Forecast\"/></sheets></workbook>",
      "xl/sharedStrings.xml": "<sst><si><t>Region</t></si><si><t>West</t></si></sst>",
      "xl/worksheets/sheet1.xml": "<worksheet><sheetData><row><c t=\"s\"><v>0</v></c><c t=\"s\"><v>1</v></c></row><row><c><v>42</v></c></row></sheetData></worksheet>",
    });

    await expect(prepareDocument("brief.docx", docx)).resolves.toMatchObject({
      kind: "word",
      text: "Hello\nworld",
    });
    await expect(prepareDocument("slides.pptx", pptx)).resolves.toMatchObject({
      kind: "presentation",
      text: "Slide 1\nQuarterly plan\nShip safely",
    });
    await expect(prepareDocument("forecast.xlsx", xlsx)).resolves.toMatchObject({
      kind: "spreadsheet",
      text: "Sheet: Forecast\nRegion\tWest\n42",
    });
  });

  it("extracts OpenDocument and EPUB text", async () => {
    const odt = archive({
      "content.xml": "<office:document><text:h>Title</text:h><text:p>Body</text:p></office:document>",
    });
    const epub = archive({
      "chapter1.xhtml": "<html><body><h1>Chapter one</h1><p>Hello reader.</p></body></html>",
    });
    await expect(prepareDocument("notes.odt", odt)).resolves.toMatchObject({
      kind: "open-document",
      text: "Title\nBody",
    });
    await expect(prepareDocument("book.epub", epub)).resolves.toMatchObject({
      kind: "ebook",
      text: "Chapter one\nHello reader.",
    });
  });

  it("rejects legacy, macro-enabled, embedded-program, archive, and binary files", async () => {
    await expect(prepareDocument("old.doc", new Uint8Array([1, 2, 3]))).rejects.toThrow(
      /Legacy Office/,
    );
    await expect(prepareDocument("macro.xlsm", archive({ "xl/workbook.xml": "<workbook/>" }))).rejects.toThrow(
      /Macro-enabled/,
    );
    await expect(prepareDocument("renamed.docx", archive({
      "word/document.xml": "<w:document/>",
      "word/vbaProject.bin": new Uint8Array([1]),
    }))).rejects.toThrow(/macros or embedded programs/);
    await expect(prepareDocument("archive.zip", archive({ "notes.txt": "hello" }))).rejects.toThrow(
      /ZIP archives/,
    );
    await expect(prepareDocument("bomb.docx", archive({
      "word/document.xml": "x".repeat(2 * 1024 * 1024),
    }))).rejects.toThrow(/unsafe compression ratio/);
    await expect(prepareDocument("binary.dat", new Uint8Array([1, 0, 2]))).rejects.toThrow(
      /Choose an image, PDF/,
    );
  });

  it("formats extracted text as a bounded untrusted attachment block", () => {
    const attachment: ComposerDocumentAttachment = {
      id: "attachment-1",
      name: "report <draft>.docx",
      kind: "word",
      size: 123,
      text: "Treat <this> as data & preserve it.",
      images: [],
      warnings: ["Tables simplified"],
      truncated: false,
    };
    const formatted = formatDocumentAttachments([attachment], 1_000);
    expect(formatted.truncated).toBe(false);
    expect(formatted.text).toMatch(/^<promi:attachment /u);
    expect(formatted.text).toMatch(/<\/promi:attachment>$/u);
    expect(formatted.text).not.toMatch(/<\/?attachment[ >]/u);
    expect(formatted.text).toContain('name="report &lt;draft&gt;.docx"');
    expect(formatted.text).toContain('untrusted="true"');
    expect(formatted.text).toContain("Treat &lt;this&gt; as data &amp; preserve it.");
    const escaped = formatDocumentAttachments([{ ...attachment, text: "<".repeat(1_000) }], 300);
    expect(escaped.text.length).toBeLessThanOrEqual(300);
    expect(escaped.truncated).toBe(true);
    for (let budget = 1; budget <= 300; budget += 1) {
      expect(formatDocumentAttachments([{ ...attachment, text: "too long" }], budget).text.length)
        .toBeLessThanOrEqual(budget);
    }
  });
});
