import { CodeToolActivity } from "./CodeToolActivity.js";
import type { ToolActivityRendererProps } from "./tool-activity-renderers.js";

export function McpScriptToolActivity(props: ToolActivityRendererProps) {
  return (
    <CodeToolActivity
      {...props}
      codeArgument="code"
      codeLabel="Code"
      language="javascript"
      tabbedResult
    />
  );
}
