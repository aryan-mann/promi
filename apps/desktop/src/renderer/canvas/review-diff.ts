import { markEdits, pickRanges, tokenize, type FileData, type HunkTokens, type RangeTokenNode } from "react-diff-view";

import { highlightCode } from "../code-highlighting.js";
import { canvasCodeLanguage } from "./CanvasCode.js";

export function summarizeDiff(file: FileData) {
  let additions = 0;
  let deletions = 0;
  let context = 0;
  for (const hunk of file.hunks) {
    for (const change of hunk.changes) {
      if (change.type === "insert") additions++;
      else if (change.type === "delete") deletions++;
      else context++;
    }
  }
  // Git can describe an empty file gaining its first lines as a modification.
  const oneSided = context === 0 && (additions > 0) !== (deletions > 0);
  return { additions, deletions, oneSided };
}

type SyntaxRange = RangeTokenNode & { className: string };

/** Highlight each side of a hunk together, so multiline strings and comments keep their color.
 * Only ranges and classes reach the diff renderer. The selectable text comes from the patch. */
function syntaxRanges(file: FileData, language: string, side: "old" | "new"): SyntaxRange[] {
  const ranges: SyntaxRange[] = [];
  if (language === "plaintext") return ranges;
  const template = document.createElement("template");
  for (const hunk of file.hunks) {
    const source = hunk.changes
      .filter((change) => change.type !== (side === "old" ? "insert" : "delete"))
      .map((change) => change.content).join("\n");
    if (!source) continue;
    template.innerHTML = highlightCode(source, language);
    let lineNumber = side === "old" ? hunk.oldStart : hunk.newStart;
    let start = 0;
    const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const className = node.parentElement?.className;
      const parts = (node.nodeValue ?? "").split("\n");
      for (const [i, text] of parts.entries()) {
        if (i) {
          lineNumber++;
          start = 0;
        }
        if (className && text) ranges.push({ type: "syntax", className, lineNumber, start, length: text.length });
        start += text.length;
      }
    }
  }
  return ranges;
}

export function reviewTokens(file: FileData, path: string): HunkTokens | null {
  // tokenize allocates up to the absolute last line on both sides. Keep sparse patches,
  // minified bundles and large rewrites on the ordinary plain diff path.
  let lines = 0;
  let chars = 0;
  for (const hunk of file.hunks) {
    if (hunk.oldStart + hunk.oldLines > 20_000 || hunk.newStart + hunk.newLines > 20_000) return null;
    for (const change of hunk.changes) {
      lines++;
      chars += change.content.length;
      if (lines > 1500 || chars > 100_000 || change.content.length > 1000) return null;
    }
  }
  if (!lines || file.isBinary) return null;
  try {
    const language = canvasCodeLanguage(path);
    const oldRanges = syntaxRanges(file, language, "old");
    const newRanges = syntaxRanges(file, language, "new");
    return tokenize(file.hunks, {
      enhancers: [pickRanges(oldRanges, newRanges), markEdits(file.hunks, { type: "line" })],
    });
  } catch {
    // An unsupported grammar or tokenization failure must not block reading or commenting.
    return null;
  }
}
