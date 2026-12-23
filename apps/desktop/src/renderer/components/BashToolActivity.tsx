import { CodeToolActivity } from "./CodeToolActivity.js";
import type { ToolActivityRendererProps } from "./tool-activity-renderers.js";

export function BashToolActivity(props: ToolActivityRendererProps) {
  return (
    <CodeToolActivity
      {...props}
      codeArgument="command"
      codeLabel="Command"
      language="bash"
    />
  );
}
