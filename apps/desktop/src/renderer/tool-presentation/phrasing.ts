import type { NormalizedToolActivity, ToolActivityStatus } from "./types.js";

const MAX_ACTIVITY_SUMMARY_LENGTH = 128;
const PHASE_VERBS: Readonly<Record<string, { inProgress: string; infinitive: string }>> = {
  Changed: { inProgress: "Changing", infinitive: "change" },
  Checked: { inProgress: "Checking", infinitive: "check" },
  Created: { inProgress: "Creating", infinitive: "create" },
  Edited: { inProgress: "Editing", infinitive: "edit" },
  Listed: { inProgress: "Listing", infinitive: "list" },
  Moved: { inProgress: "Moving", infinitive: "move" },
  Removed: { inProgress: "Removing", infinitive: "remove" },
  Cancelled: { inProgress: "Cancelling", infinitive: "cancel" },
  Called: { inProgress: "Calling", infinitive: "call" },
  Queued: { inProgress: "Queueing", infinitive: "queue" },
  Restarted: { inProgress: "Restarting", infinitive: "restart" },
  Notified: { inProgress: "Notifying", infinitive: "notify" },
  Started: { inProgress: "Starting", infinitive: "start" },
  Stopped: { inProgress: "Stopping", infinitive: "stop" },
  Reopened: { inProgress: "Reopening", infinitive: "reopen" },
  Presented: { inProgress: "Presenting", infinitive: "present" },
  Ran: { inProgress: "Running", infinitive: "run" },
  Read: { inProgress: "Reading", infinitive: "read" },
  Searched: { inProgress: "Searching", infinitive: "search" },
  Sent: { inProgress: "Sending", infinitive: "send" },
  Showed: { inProgress: "Showing", infinitive: "show" },
  Triggered: { inProgress: "Triggering", infinitive: "trigger" },
  Updated: { inProgress: "Updating", infinitive: "update" },
  Waited: { inProgress: "Waiting", infinitive: "wait" },
  Written: { inProgress: "Writing", infinitive: "write" },
};

export function summarizeDescriptions(descriptions: readonly string[]): string {
  const summary = joinDescriptions(descriptions);
  if (summary.length <= MAX_ACTIVITY_SUMMARY_LENGTH || descriptions.length < 3) return summary;
  const omitted = descriptions.length - 2;
  const penultimate = descriptions.at(-2) as string;
  const final = descriptions.at(-1) as string;
  return `Did ${String(omitted)} ${omitted === 1 ? "thing" : "things"}, ${lowercaseFirst(penultimate)}, and ${lowercaseFirst(final)}`;
}

function joinDescriptions(descriptions: readonly string[]): string {
  if (descriptions.length === 0) return "Worked";
  if (descriptions.length === 1) return descriptions[0] as string;
  const continuations = descriptions.slice(1).map(lowercaseFirst);
  if (descriptions.length === 2) {
    return `${descriptions[0]} and ${continuations[0]}`;
  }
  return `${descriptions[0]}, ${continuations.slice(0, -1).join(", ")}, and ${continuations.at(-1)}`;
}

export function joinMatchingDescriptions(left: string, right: string): string {
  const leftSpace = left.indexOf(" ");
  const rightSpace = right.indexOf(" ");
  const leftVerb = leftSpace > 0 ? left.slice(0, leftSpace) : "";
  const rightVerb = rightSpace > 0 ? right.slice(0, rightSpace) : "";
  if (leftVerb && leftVerb === rightVerb) {
    return `${left} and ${right.slice(rightSpace + 1)}`;
  }
  return `${left} and ${lowercaseFirst(right)}`;
}

function lowercaseFirst(value: string): string {
  return value ? `${value[0]?.toLocaleLowerCase()}${value.slice(1)}` : value;
}

export function toolActivitiesStatus(
  activities: readonly NormalizedToolActivity[],
): ToolActivityStatus {
  if (activities.some((activity) => activity.status === "in-progress")) return "in-progress";
  if (activities.some((activity) => activity.status === "error")) return "error";
  return "complete";
}

export function descriptionForStatus(
  description: string,
  status: ToolActivityStatus,
): string {
  if (status === "complete") return description;
  const separator = description.indexOf(" ");
  const verb = separator < 0 ? description : description.slice(0, separator);
  const remainder = separator < 0 ? "" : description.slice(separator);
  const forms = PHASE_VERBS[verb];
  if (!forms) return description;
  return status === "in-progress"
    ? `${forms.inProgress}${remainder}`
    : `Couldn't ${forms.infinitive}${remainder}`;
}
