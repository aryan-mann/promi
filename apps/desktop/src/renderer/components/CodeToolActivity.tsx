import { ChevronRight } from "lucide-react";

import { normalizeWorkToolEntry } from "../assistant-work.js";
import { presentToolActivities } from "../tool-presentation.js";
import { Button } from "./ui/button.js";
import { CodeHighlighted } from "./CodeHighlighted.js";
import type { ToolActivityRendererProps } from "./tool-activity-renderers.js";
import { ToolResult } from "./ToolResult.js";
import { ToolStatusIcon } from "./ToolStatusIcon.js";
import { useWorkDisclosure } from "./WorkExpansion.js";

interface CodeToolActivityProps extends ToolActivityRendererProps {
  codeArgument: string;
  codeLabel: string;
  language: string;
  /** Show a result with several output blocks one block at a time, behind tabs. */
  tabbedResult?: boolean;
}

export function CodeToolActivity({
  entry,
  codeArgument,
  codeLabel,
  language,
  tabbedResult = false,
}: CodeToolActivityProps) {
  const [open, setOpen] = useWorkDisclosure(false);
  const activity = normalizeWorkToolEntry(entry);
  const presentation = presentToolActivities([activity]);
  const description = presentation.activities[0]?.longDescription ?? presentation.summary;
  const codeValue = activity.input[codeArgument];
  const code = typeof codeValue === "string" ? codeValue : "";

  return (
    <div className="tool-detail" data-semantic-id="code-tool-activity">
      <Button unstyled
        type="button"
        className="tool-detail-head"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
      >
        <ChevronRight
          className={open ? "tool-caret open" : "tool-caret"}
          aria-hidden="true"
        />
        <span>{description}</span>
        <ToolStatusIcon status={activity.status} />
      </Button>
      {open ? (
        <div className="tool-detail-body">
          <span className="tool-label">{codeLabel}</span>
          <CodeHighlighted code={code} language={language} />
          {activity.result ? <ToolResult result={activity.result} tabbed={tabbedResult} /> : null}
        </div>
      ) : null}
    </div>
  );
}
