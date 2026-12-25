/// <reference types="vite/client" />
import katex from "katex";
import type { ComponentProps } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";

import css from "./markdown.css?inline";

const plugins: ComponentProps<typeof ReactMarkdown>["remarkPlugins"] = [
  remarkGfm,
  [remarkMath, { singleDollarTextMath: false }],
];
const maxMathLines = 100;
const maxMathChars = 10_000;

// CommonMark consumes the backslashes in \(...\). Translate complete pairs
// before parsing, skipping escaped backslashes and inline code spans.
function inlineMath(line: string) {
  if (!line.includes("\\(")) return line;
  let result = "";
  let start = 0;
  for (const token of line.matchAll(/`+|\\\\|\\[()]/gu)) {
    const index = token.index;
    if (index < start) continue;
    const marker = token[0];
    if (marker.startsWith("`")) {
      const close = line.indexOf(marker, index + marker.length);
      if (close < 0) break;
      result += line.slice(start, close + marker.length);
      start = close + marker.length;
    } else if (marker === "\\(") {
      const close = line.indexOf("\\)", index + 2);
      if (close < 0) break;
      const body = line.slice(index + 2, close);
      result += line.slice(start, index) + "$$" + body + "$$";
      start = close + 2;
    }
  }
  return result + line.slice(start);
}

function prepareMath(source: string) {
  const lines = source.split(/\r?\n/u);
  let fence: string | undefined;
  return lines.map((line, index) => {
    const run = /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
    if (fence) {
      if (run && run.startsWith(fence) && line.trim() === run) fence = undefined;
      return line;
    }
    if (run) {
      fence = run;
      return line;
    }
    const text = line.trim();
    if (text === "\\[") {
      const end = lines.slice(index + 1, index + maxMathLines).findIndex(value => value.trim() === "\\]");
      if (end >= 0) {
        lines[index + 1 + end] = "$$";
        return "$$";
      }
    }
    if (text.length > 4 && ((text.startsWith("\\[") && text.endsWith("\\]")) ||
        (text.startsWith("$$") && text.endsWith("$$")))) {
      return `$$\n${text.slice(2, -2)}\n$$`;
    }
    return inlineMath(line);
  }).join("\n");
}

const components: Components = {
  a: ({ children }) => <>{children}</>,
  img: ({ alt }) => alt ? <span className="md-alt">{alt}</span> : null,
  table: ({ children }) => <div className="md-table"><table>{children}</table></div>,
  pre: ({ node, children }) => {
    const first = node?.children[0];
    const classes = first?.type === "element" && first.properties.className;
    if (Array.isArray(classes) && classes.includes("math-display")) return <>{children}</>;
    return <pre>{children}</pre>;
  },
  code: ({ className, children }) => {
    const classes = className?.split(/\s+/u);
    const displayMode = classes?.includes("math-display") ?? false;
    if ((!displayMode && !classes?.includes("math-inline")) || typeof children !== "string" ||
        children.length > maxMathChars || children.split("\n").length > maxMathLines) {
      return <code>{children}</code>;
    }
    // Only KaTeX-generated, untrusted-mode markup goes through this sink.
    const html = katex.renderToString(children, {
      displayMode, output: "htmlAndMathml", trust: false, throwOnError: false, maxExpand: 1_000, maxSize: 20,
    });
    const Tag = displayMode ? "div" : "span";
    return <Tag className="md-math" dangerouslySetInnerHTML={{ __html: html }} />;
  },
};

export function Markdown({ children, className }: { children: string; className?: string }) {
  return (
    <div data-ui="markdown" className={className}>
      {/* React deduplicates this inline style by its resource identifier. */}
      <style href="promi-app-markdown" precedence="app">{css}</style>
      <ReactMarkdown skipHtml urlTransform={() => undefined} remarkPlugins={plugins} components={components}>
        {prepareMath(children)}
      </ReactMarkdown>
    </div>
  );
}
