import { afterEach, describe, expect, it, vi } from "vitest";

const { tasks } = vi.hoisted(() => {
  const tasks: Array<ReturnType<typeof import("pdfjs-dist").getDocument>> = [];
  return { tasks };
});
vi.mock("pdfjs-dist/legacy/build/pdf.mjs", async (importOriginal) => {
  const pdfjs = await importOriginal<typeof import("pdfjs-dist")>();
  return { ...pdfjs, getDocument(...args: Parameters<typeof pdfjs.getDocument>) {
    const task = pdfjs.getDocument(...args);
    tasks.push(task);
    return task;
  } };
});

// Only adapt Vite's asset URL to Node. Parsing and workers are the actual PDF.js implementation.
vi.mock("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url", async () => {
  const { createRequire } = await import("node:module");
  const { pathToFileURL } = await import("node:url");
  return { default: pathToFileURL(createRequire(import.meta.url).resolve("pdfjs-dist/legacy/build/pdf.worker.min.mjs")).href };
});

import { prepareDocument } from "./composer-attachments.js";

afterEach(async () => {
  await Promise.all(tasks.splice(0).map((task) => task.destroy()));
});

function textPdf(): Uint8Array {
  const content = "BT /F1 12 Tf 72 720 Td (Promi PDF attachment) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let document = "%PDF-1.4\n";
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(document.length);
    document += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = document.length;
  document += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) document += `${String(offset).padStart(10, "0")} 00000 n \n`;
  document += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(document);
}

describe("PDF attachment dependency boundary", () => {
  it("extracts a real PDF and releases its loading task", async () => {
    await expect(prepareDocument("fixture.pdf", textPdf())).resolves.toMatchObject({
      kind: "pdf", text: "Page 1\nPromi PDF attachment", images: [], truncated: false,
    });
    expect(tasks).toHaveLength(1);
    expect(tasks[0]?.destroyed).toBe(true);
  });

  it("releases the task when a malformed PDF cannot be loaded", async () => {
    await expect(prepareDocument("broken.pdf", new TextEncoder().encode("%PDF-1.4\nbroken")))
      .rejects.toThrow("Could not read this PDF");
    expect(tasks).toHaveLength(1);
    expect(tasks[0]?.destroyed).toBe(true);
  });
});
