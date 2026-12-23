import { memo } from "react";
import { highlightCode, normalizeCodeLanguage } from "../code-highlighting.js";

interface CodeHighlightedProps {
  code: string;
  language?: string;
}

export const CodeHighlighted = memo(function CodeHighlighted({ code, language }: CodeHighlightedProps) {
  const resolvedLanguage = normalizeCodeLanguage(language ?? "javascript");
  return (
    <div className="code-highlighted" data-semantic-id="highlighted-code" style={{ backgroundColor: "var(--code-highlight-bg)" }}>
      <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}><code
        data-lang={resolvedLanguage}
        dangerouslySetInnerHTML={{ __html: highlightCode(code, resolvedLanguage) }}
      /></pre>
    </div>
  );
});
