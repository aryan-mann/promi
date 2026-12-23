import type { PluginPreference, PluginState } from "@promi/protocol";
import { AWAITING_CODE_APPROVAL } from "./constants.js";
import type { Candidate, NativePluginManagerOptions } from "./types.js";

/** Static manifest/distribution policy, shared by reads, saves and publication. */
function policy({ plugin: { definition }, declaration, piPackage, bundled }: Candidate) {
  const provider = !!piPackage || (declaration?.providers?.length ?? 0) > 0;
  return {
    canDisable: definition.activation !== "core",
    automatic: definition.activation === "automatic",
    code: !declaration ? "resource" : bundled ? "bundled" : provider ? "provider" : "approval",
  } as const;
}

/** Also applies to a retained lifecycle record with no discoverable candidate. */
export function setupProblem(id: string, setup: NativePluginManagerOptions["setupState"]): string | undefined {
  try {
    if (setup?.getForAuthority(id)) return "Plugin setup is incomplete; explicit recovery is required";
  } catch { return "Plugin setup is unavailable; explicit recovery is required"; }
}

/** Selection is about this discovery, not the previous owner of the same id. A reload
 * retries publication failures; a read of the current publication must include them. */
export function activationPlan(candidate: Candidate, override: boolean | undefined,
  setup: NativePluginManagerOptions["setupState"], failure?: string) {
  const { canDisable, automatic, code } = policy(candidate);
  const preference: PluginPreference = !canDisable ? "enabled" : override === undefined
    ? automatic ? "automatic" : "disabled" : override ? "enabled" : "disabled";
  const wanted = preference !== "disabled";
  const problem = setupProblem(candidate.plugin.definition.id, setup) ?? failure ?? candidate.problem;

  // Only eligible candidates may be loaded. Thus a provider is either on by
  // default or explicitly enabled; its exemption never overrides a saved off.
  const exempt = code === "bundled" || code === "provider";
  return { preference, canDisable, wanted, problem, eligible: wanted && !problem, code, exempt } as const;
}

/** A saved choice can retry a failed publication, but cannot override discovery policy. */
export function preferenceChange(candidate: Candidate, preference: PluginPreference) {
  const { canDisable, automatic, code } = policy(candidate);
  if (!canDisable) throw new Error("Required plugin cannot be disabled");
  if (preference === "automatic" && !automatic) throw new Error("Plugin has no automatic activation");
  if (preference === "enabled" && candidate.problem) throw new Error(candidate.problem);
  return {
    override: preference === "automatic" ? undefined : preference === "enabled",
    pinSettingsConsent: preference === "enabled" && (code === "approval" || code === "provider"),
  };
}

/** Pending is an apply state, not permission to use an unpublished source. */
export function activationStatus({ wanted, problem }: ReturnType<typeof activationPlan>, enabled: boolean,
  progress: { reloadNeeded: boolean; queued: boolean; applying: boolean; error?: string }): Pick<PluginState, "status" | "message"> {
  if (problem === AWAITING_CODE_APPROVAL) return { status: "disabled" };
  if (problem) return { status: wanted ? "unavailable" : "disabled", message: problem };
  const unapplied = wanted !== enabled;
  if ((!progress.error && progress.reloadNeeded) || (unapplied && (progress.queued || progress.applying))) {
    return { status: "installing", message: progress.applying ? "Applying plugin settings…" : progress.queued
      ? "Saved · waiting to apply…" : "Saved. Reload resources to apply." };
  }
  if (unapplied && progress.error) return { status: wanted ? "unavailable" : "disabled",
    message: `Couldn't ${wanted ? "turn on" : "turn off"}: ${progress.error}` };
  return { status: enabled ? "enabled" : "disabled" };
}
