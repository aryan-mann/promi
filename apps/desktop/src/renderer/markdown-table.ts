/**
 * How a Markdown table cell may wrap. Short cells, such as names, numbers and paths, keep their
 * natural width; longer prose wraps at word boundaries between a readable minimum and maximum
 * width. When the columns cannot fit, the table scrolls sideways instead of squeezing them.
 */
export type MarkdownTableCellWrap = "nowrap" | "prose";

/** Wrappable text (excluding inline code) at or below this many characters stays on one line. */
export const MARKDOWN_TABLE_SHORT_CELL_LENGTH = 32;

export function markdownTableCellWrap(proseLength: number): MarkdownTableCellWrap {
  return proseLength <= MARKDOWN_TABLE_SHORT_CELL_LENGTH ? "nowrap" : "prose";
}
