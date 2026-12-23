import { Check, LoaderCircle, X } from "lucide-react";

import type { ToolActivityStatus } from "../tool-presentation.js";

export function ToolStatusIcon({ status }: { status: ToolActivityStatus }) {
  const StatusIcon =
    status === "error"
      ? X
      : status === "complete"
        ? Check
        : LoaderCircle;
  const label = status === "in-progress" ? "in progress" : status;
  return (
    <span
      className={`tool-status tool-status-${status}`}
      title={label}
      aria-label={`Tool status: ${label}`}
    >
      <StatusIcon className={status === "in-progress" ? "spin" : undefined} aria-hidden="true" />
    </span>
  );
}
