import { MAX_SEARCH_TERM_LENGTH, recordValue, stringValue, toolPayload } from "./helpers.js";
import { resultForPresentation } from "./normalize.js";
import type { ToolActivityStatus, ToolPresentation, ToolResultPresentation } from "./types.js";

/** Retired onboarding tools still appear in older Main Chat histories. */
const ONBOARDING_TOOL_DESCRIPTIONS: Readonly<Record<string, string>> = {
  get_onboarding_requirements: "Checked onboarding requirements",
  read_onboarding: "Read onboarding answers",
  update_onboarding: "Updated onboarding answers",
  read_user_info: "Read personal information",
  write_user_info: "Saved personal information",
  save_profile_research: "Saved profile research",
  submit_verification: "Checked onboarding answers",
};

export const appToolPresentations: readonly ToolPresentation[] = [
  {
    id: "self-reload",
    matches: (toolName) => toolName === "self_reload",
    shortDescription: (_input, _result, status) => selfReloadDescription(status),
    longDescription: (_input, _result, status) => selfReloadDescription(status),
    pluralizedDescription: () => "Triggered my own rebirth",
  },
  {
    id: "self-lifecycle",
    matches: (toolName) => toolName === "app" || toolName === "self_lifecycle",
    groupKey: (input, result) => `${lifecycleKind(input)}:${stringValue(input.jobId)}:${Boolean(result?.isError || result?.status === "error")}:${selfLifecycleDescription(input, result, "complete")}`,
    shortDescription: selfLifecycleDescription,
    longDescription: (input, result, status) => {
      const description = selfLifecycleDescription(input, result, status);
      if (status === "error" && lifecycleKind(input) !== "status") {
        return `${description}. Check Promi status before trying again; the outcome may be unknown.`;
      }
      if (status !== "complete") return description;
      const job = recordValue(toolPayload(result).job);
      if (lifecycleKind(input) !== "status" && job.action !== lifecycleKind(input) && !(lifecycleKind(input) === "cancel" && job.id === input.jobId)) return description;
      const phase = stringValue(job.phase);
      const phases: Readonly<Record<string, string>> = {
        installing: "Installing dependencies", building: "Preparing update", draining: "Waiting for active work", cancelling: "Cancelling Promi operation", stopping: "Stopping Promi",
        starting: "Starting Promi", publishing: "Switching versions", succeeded: "Operation finished",
        failed: "Operation failed", cancelled: "Operation cancelled",
      };
      return phases[phase] ? `${description} · ${phases[phase]}` : description;
    },
    pluralizedDescription: (count, activities) => {
      const first = activities[0];
      return first ? `${selfLifecycleDescription(first.input, resultForPresentation(first), first.status)} ${count} times` : "Managed Promi operations";
    },
  },
  {
    id: "settings",
    matches: (toolName) => toolName === "settings",
    groupKey: (input) => `${stringValue(input.kind)}:${stringValue(input.key)}`,
    shortDescription: settingsDescription,
    longDescription: settingsDescription,
    pluralizedDescription: (count) => `Worked with settings ${count} times`,
  },
  {
    id: "self-config-update",
    matches: (toolName) => toolName === "self_config_update",
    groupKey: (input) => `${stringValue(input.config) || (input.sandbox ? "core.security" : "settings")}:${stringValue(input.operation) || "update"}`,
    shortDescription: (input, result, status) => selfConfigUpdateDescription(input, result, status),
    longDescription: (input, result, status) => selfConfigUpdateDescription(input, result, status),
    pluralizedDescription: (count) => `Updated settings ${count} times`,
  },
  {
    id: "self-config-read",
    matches: (toolName) => toolName === "self_config_read",
    groupKey: (input) => stringValue(input.action) || "search",
    shortDescription: (input, _result, status) => selfConfigDescription(input, status),
    longDescription: (input, _result, status) => selfConfigDescription(input, status),
    pluralizedDescription: (count) => `Checked settings ${count} times`,
  },
  ...Object.entries(ONBOARDING_TOOL_DESCRIPTIONS).map(([toolName, description]): ToolPresentation => ({
    id: toolName,
    matches: (candidate) => candidate === toolName,
    shortDescription: () => description,
    longDescription: () => description,
    pluralizedDescription: (count) => `${description} ${count} times`,
  })),
];

function lifecycleKind(input: Readonly<Record<string, unknown>>): string {
  return stringValue(input.kind) || stringValue(input.action);
}

function settingsDescription(
  input: Readonly<Record<string, unknown>>,
  result: ToolResultPresentation | undefined,
  status: ToolActivityStatus,
): string {
  const kind = stringValue(input.kind), key = stringValue(input.key);
  const name = key.startsWith("plugin.") ? `the ${key.slice("plugin.".length)} plugin` : key;
  if (kind === "search") {
    const query = stringValue(input.query).trim();
    return query ? `Searched settings for “${query.slice(0, MAX_SEARCH_TERM_LENGTH)}”` : "Listed settings";
  }
  if (kind === "describe" || kind === "read") return status === "error" ? `Couldn't read ${name || "a setting"}` : `Checked ${name || "a setting"}`;
  if (kind === "request_secret") {
    if (status === "in-progress") return `Asking you for ${key || "a key"}`;
    if (status === "error") return `Couldn't ask for ${key || "a key"}`;
    return toolPayload(result).status === "saved" ? `Saved ${key || "a key"}` : `You didn't save ${key || "a key"}`;
  }
  if (status === "in-progress") return `Asking to change ${name || "a setting"}`;
  if (status === "error") return `Couldn't change ${name || "a setting"}`;
  if (stringValue(toolPayload(result).message).includes("declined")) return `Didn't change ${name || "a setting"}`;
  return `Changed ${name || "a setting"}`;
}

function selfLifecycleDescription(
  input: Readonly<Record<string, unknown>>,
  result: ToolResultPresentation | undefined,
  status: ToolActivityStatus,
): string {
  const action = lifecycleKind(input);
  if (action === "reload") return status === "in-progress" ? "Queuing a reload" : status === "error" ? "Couldn't reload" : "Queued a reload";
  if (action === "status") {
    if (status === "in-progress") return "Checking Promi status";
    if (status === "error") return "Couldn't check Promi status";
  }
  const requests: Readonly<Record<string, string>> = {
    restart: "a Promi restart", rebuild: "a Promi update",
    rollback: "a restore of the previous Promi version", cancel: "cancellation of the Promi operation",
  };
  const request = requests[action] ?? "a Promi operation";
  if (status === "in-progress") return `Requesting ${request}`;
  if (status === "error") return `Couldn't request ${request}`;
  const payload = toolPayload(result);
  if (payload.supported === false) return "Promi app controls unavailable";
  if (action === "status") return "Checked Promi status";
  if (/declined/i.test(stringValue(payload.message))) {
    return action === "cancel" ? "Cancellation declined" : "Promi operation declined";
  }
  const job = recordValue(payload.job);
  if (action === "cancel") {
    return Boolean(stringValue(input.jobId)) && job.id === input.jobId && job.phase === "cancelled"
      ? "Cancelled the Promi operation" : `Requested ${request}`;
  }
  // Completion of a tool call is acceptance of a request, not completion of its job.
  return job.action === action && ["installing", "building", "draining", "cancelling", "stopping", "starting", "publishing"].includes(stringValue(job.phase))
    ? `Queued ${request}` : `Requested ${request}`;
}

function selfReloadDescription(status: ToolActivityStatus): string {
  if (status === "in-progress") return "Triggering my own rebirth";
  if (status === "error") return "Couldn't trigger my own rebirth";
  return "Triggered my own rebirth";
}

function selfConfigDescription(input: Readonly<Record<string, unknown>>, status: ToolActivityStatus): string {
  if (!Object.hasOwn(input, "action")) {
    if (status === "in-progress") return "Checking myself before I wreck myself";
    if (status === "error") return "Couldn't check myself before I wrecked myself";
    return "Checked myself before I wrecked myself";
  }
  const config = stringValue(input.config);
  if (input.action === "describe") return config ? `Read settings for ${config}` : "Read setting details";
  if (input.action === "read") return config ? `Checked ${config} settings` : "Checked settings";
  const query = stringValue(input.query).trim();
  return query ? `Searched settings for “${query.slice(0, MAX_SEARCH_TERM_LENGTH)}”` : "Listed settings";
}

function selfConfigUpdateDescription(
  input: Readonly<Record<string, unknown>>,
  result: ToolResultPresentation | undefined,
  status: ToolActivityStatus,
): string {
  if (!input.config && !input.sandbox) {
    if (status === "in-progress") return "Updating myself";
    if (status === "error") return "Couldn't update myself";
    return "Updated myself";
  }
  const config = stringValue(input.config) || "sandbox";
  if (status === "in-progress") return `Confirming changes to ${config}`;
  if (status === "error") return `Couldn't update ${config}`;
  if (stringValue(toolPayload(result).message).includes("declined")) return `Didn't change ${config}`;
  return `Updated ${config}`;
}
