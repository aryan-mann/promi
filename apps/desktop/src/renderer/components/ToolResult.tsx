import { useState, type KeyboardEvent } from "react";

import { TranscriptImage } from "./ChatImage.js";
import { scriptResultLayout } from "../script-result-layout.js";
import type { ToolResultPresentation } from "../tool-presentation.js";

type ResultPart = ToolResultPresentation["content"][number];

function ResultPartView({ part, messageId }: { part: ResultPart; messageId?: string }) {
  if (part.type === "text") return <pre>{part.text}</pre>;
  if (part.type === "storedImage" && messageId && part.index !== undefined) {
    return <TranscriptImage messageId={messageId} index={part.index} alt="Tool result image" />;
  }
  return <span>Image result</span>;
}

/**
 * A tool call's result in an expanded work line: one box, at most 800px tall, that scrolls when
 * the output is longer (styles.css `.tool-result`). With `tabbed`, a script result with several
 * output blocks shows one block at a time behind tabs named after the tool each block came from,
 * or numbered.
 */
export function ToolResult({ result, tabbed = false }: { result: ToolResultPresentation; tabbed?: boolean }) {
  const layout = tabbed ? scriptResultLayout(result) : undefined;
  if (layout && layout.sections.length > 1) return <TabbedToolResult layout={layout} messageId={result.id} />;
  return (
    <>
      <span className="tool-label">Result</span>
      <div className="tool-result" data-semantic-id="tool-result" tabIndex={0}>
        {result.content.map((part, index) => <ResultPartView key={index} part={part} messageId={result.id} />)}
      </div>
    </>
  );
}

function TabbedToolResult({ layout, messageId }: { layout: ReturnType<typeof scriptResultLayout>; messageId?: string }) {
  const [selected, setSelected] = useState(0);
  const active = Math.min(selected, layout.sections.length - 1);
  const section = layout.sections[active];
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const last = layout.sections.length - 1;
    const next = event.key === "ArrowRight" ? (active === last ? 0 : active + 1)
      : event.key === "ArrowLeft" ? (active === 0 ? last : active - 1)
        : event.key === "Home" ? 0
          : event.key === "End" ? last
            : undefined;
    if (next === undefined) return;
    event.preventDefault();
    setSelected(next);
    const tabs = event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=tab]");
    tabs[next]?.focus();
  };
  return (
    <>
      <span className="tool-label">Result</span>
      {layout.summary ? <span className="tool-result-summary">{layout.summary}</span> : null}
      <div className="tool-result-tabs" role="tablist" aria-label="Script output" onKeyDown={move}>
        {layout.sections.map((item, index) => (
          <button
            key={index}
            type="button"
            role="tab"
            className="tool-result-tab"
            aria-selected={index === active}
            tabIndex={index === active ? 0 : -1}
            title={item.label}
            onClick={() => setSelected(index)}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div className="tool-result" data-semantic-id="tool-result" role="tabpanel" aria-label={section?.label} tabIndex={0}>
        {section ? <ResultPartView part={section.part} messageId={messageId} /> : null}
      </div>
    </>
  );
}
