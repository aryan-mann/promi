import { MAX_SEARCH_TERM_LENGTH, recordValue, stringValue, toolPayload } from "./helpers.js";
import { pluginInstallIndicator, pluginSettingChange, pluginToolPresentation } from "./plugin-install.js";
import { resultForPresentation } from "./normalize.js";
import type { NormalizedToolActivity, ToolActivityStatus, ToolPresentation, ToolResultPresentation } from "./types.js";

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
  pluginToolPresentation,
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
      const phase = jobPresentation(input, toolPayload(result));
      return phase ? `${description} · ${phase.label}` : description;
    },
    pluralizedDescription: (count, activities) => {
      const first = activities[0];
      return first ? `${selfLifecycleDescription(first.input, resultForPresentation(first), first.status)} ${count} times` : "Managed Promi operations";
    },
  },
  {
    id: "settings",
    matches: (toolName) => toolName === "settings",
    groupKey: (input, result) => `${stringValue(input.kind)}:${stringValue(input.key)}:${stringValue(input.operation)}:${stringValue(toolPayload(result).status)}`,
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

const phases = new Map<string, { label: string; indicator: "pending" | "error" | "success" | "stopped" }>([
  ["installing", { label: "Installing dependencies", indicator: "pending" }],
  ["building", { label: "Building update", indicator: "pending" }],
  ["draining", { label: "Waiting for active work", indicator: "pending" }],
  ["cancelling", { label: "Cancelling Promi operation", indicator: "pending" }],
  ["stopping", { label: "Stopping Promi", indicator: "pending" }],
  ["starting", { label: "Starting Promi", indicator: "pending" }],
  ["publishing", { label: "Switching versions", indicator: "pending" }],
  ["succeeded", { label: "Operation finished", indicator: "success" }],
  ["failed", { label: "Operation failed", indicator: "error" }],
  ["cancelled", { label: "Operation cancelled", indicator: "stopped" }],
]);

function declined(payload: Readonly<Record<string, unknown>>) {
  return payload.requested === false || /declined/i.test(stringValue(payload.message));
}

function jobPresentation(input: Readonly<Record<string, unknown>>, payload: Readonly<Record<string, unknown>>) {
  if (input.op || payload.supported === false || declined(payload)) return;
  const action = lifecycleKind(input);
  const job = recordValue(payload.job);
  if (action === "cancel") {
    if (!stringValue(input.jobId) || job.id !== input.jobId) return;
  } else if (action !== "status" && job.action !== action) return;
  return phases.get(stringValue(job.phase));
}

/** The tool can finish while the job is only queued. Never decorate acceptance as success. */
export function lifecycleIndicator(activity: NormalizedToolActivity) {
  const plugin = pluginInstallIndicator(activity);
  if (plugin) return plugin;
  if (activity.toolName !== "app" && activity.toolName !== "self_lifecycle") return;
  const action = lifecycleKind(activity.input);
  if (activity.input.op || !["rebuild", "restart", "rollback", "cancel", "status", "reload"].includes(action)) return;
  if (activity.status === "in-progress") return "working";
  if (activity.status === "error") return "error";
  const payload = toolPayload(resultForPresentation(activity));
  if (declined(payload)) return "stopped";
  if (action === "reload" && payload.status === "queued") return "pending";
  return jobPresentation(activity.input, payload)?.indicator ?? "notice";
}

function settingsDescription(
  input: Readonly<Record<string, unknown>>,
  result: ToolResultPresentation | undefined,
  status: ToolActivityStatus,
): string {
  const change = pluginSettingChange(input, result, status);
  if (change) return change.label;
  const kind = stringValue(input.kind), key = stringValue(input.key);
  const name = key.startsWith("plugin.") ? `the ${key.slice("plugin.".length)} plugin` : key;
  if (kind === "search") {
    const query = stringValue(input.query).trim();
    return query ? `Searched settings for “${query.slice(0, MAX_SEARCH_TERM_LENGTH)}”` : "Listed settings";
  }
  if (kind === "describe" || kind === "read") return status === "error" ? `Couldn't read ${name || "a setting"}` : `Checked ${name || "a setting"}`;
  if (kind === "authorize_plugin") {
    if (status === "in-progress") return `Reviewing key access for ${name}`;
    if (status === "error") return `Couldn't verify key access for ${name}`;
    const outcome = toolPayload(result).status;
    if (outcome === "cancelled") return `Didn't grant key access to ${name}`;
    if (outcome === "approved") return `Applying key access for ${name}`;
    return outcome === "ready" ? `Verified key access for ${name}` : `Checked key access for ${name}`;
  }
  if (kind === "request_secret") {
    if (status === "in-progress") return "Waiting for private entry in Vault";
    if (status === "error") return "Couldn’t confirm the Vault save";
    const outcome = toolPayload(result).status;
    if (outcome === "cancelled") return "Vault request cancelled";
    return outcome === "saved" ? `Saved ${key || "a key"} to Vault` : "Couldn’t confirm the Vault save";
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
    restart: "a Promi restart", rebuild: input.kind === "rebuild" ? "a Promi rebuild" : "a Promi update",
    rollback: "a restore of the previous Promi version", cancel: "cancellation of the Promi operation",
  };
  const request = requests[action] ?? "a Promi operation";
  if (status === "in-progress") return `Requesting ${request}`;
  if (status === "error") return `Couldn't request ${request}`;
  const payload = toolPayload(result);
  if (payload.supported === false) return "Promi app controls unavailable";
  if (action === "status") return "Checked Promi status";
  if (declined(payload)) return action === "cancel" ? "Cancellation declined" : "Promi operation declined";
  const phase = jobPresentation(input, payload);
  if (action === "cancel") return phase?.indicator === "stopped" ? "Cancelled the Promi operation" : `Requested ${request}`;
  return phase?.indicator === "pending" ? `Queued ${request}` : `Requested ${request}`;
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
