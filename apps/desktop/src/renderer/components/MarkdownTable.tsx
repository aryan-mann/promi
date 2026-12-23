import type { ComponentProps } from "react";
type MarkdownComponentProps<T extends "table" | "th" | "td"> = ComponentProps<T>;
import { isValidElement, type ReactNode } from "react";

import { markdownTableCellWrap } from "../markdown-table.js";
import { MarkdownCode } from "./MarkdownMath.js";

/** A Markdown table in its own sideways scroller, so wide tables never squeeze the conversation. */
export function MarkdownTable(props: MarkdownComponentProps<"table">) {
  return (
    <div className="markdown-table" data-semantic-id="markdown-table">
      <table {...props} />
    </div>
  );
}

export function MarkdownTableHeaderCell({ children, align, style, ...props }: MarkdownComponentProps<"th">) {
  return <th {...props} style={align ? { ...style, textAlign: align === "char" ? undefined : align } : style} data-wrap={markdownTableCellWrap(proseLength(children))}>{children}</th>;
}

export function MarkdownTableCell({ children, align, style, ...props }: MarkdownComponentProps<"td">) {
  return <td {...props} style={align ? { ...style, textAlign: align === "char" ? undefined : align } : style} data-wrap={markdownTableCellWrap(proseLength(children))}>{children}</td>;
}

/** Wrappable characters in rendered inline Markdown. Inline code never wraps, so it is not counted. */
export function proseLength(node: ReactNode): number {
  if (typeof node === "string" || typeof node === "number") return String(node).length;
  if (Array.isArray(node)) return node.reduce<number>((total, child: ReactNode) => total + proseLength(child), 0);
  if (!isValidElement<{ children?: ReactNode }>(node) || node.type === MarkdownCode || node.type === "code" || (isValidElement<{ node?: { tagName?: string } }>(node) && node.props.node?.tagName === "code")) return 0;
  return proseLength(node.props.children);
}
