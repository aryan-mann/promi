import { updateConfig } from "@promi/client";
import type { CoreStateEnvelope, ProductConfigUpdate } from "@promi/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { invalidateCoreState, settingsStateOptions, useCoreConnection } from "../app-state-query.js";
import { Switch } from "./ui/switch.js";
import { SettingsRow } from "./SettingsSection.js";

const selectConfig = (envelope: Extract<CoreStateEnvelope, { section: "settings" }>) =>
  envelope.state.config;

export function SandboxSettings() {
  const connection = useCoreConnection();
  const queryClient = useQueryClient();
  const settingsQuery = useQuery({ ...settingsStateOptions(connection), select: selectConfig });
  const [error, setError] = useState<string>();
  const configMutation = useMutation({
    mutationFn: async (update: ProductConfigUpdate) => {
      if (!connection) throw new Error("Promi is not connected");
      const result = await updateConfig(connection, update);
      // Keep switches disabled until their authoritative values arrive.
      await invalidateCoreState(queryClient, connection, "settings");
      return result;
    },
  });
  const config = settingsQuery.data;
  const sandboxEnabled = config?.value.sandbox.enabled ?? true;
  const visibleError = error ?? settingsQuery.error?.message;
  const changeConfig = async (update: ProductConfigUpdate): Promise<void> => {
    setError(undefined);
    try {
      await configMutation.mutateAsync(update);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  return (
    <div className="settings-group security-settings" data-semantic-id="sandbox-settings">
      {visibleError ? <p className="text-[var(--danger-text)]" role="alert" data-semantic-id="settings-error">{visibleError}</p> : null}
      {!config && !settingsQuery.error ? <p role="status">Loading sandbox settings…</p> : null}
      <SettingsRow semanticId="sandbox-bash-protection" title="Bash protection"
        description="Commands only reach trusted folders."
        info="Limits what Bash commands, and programs they start, can reach: only trusted folders, with no host credentials or SSH agent."
        control={<Switch checked={sandboxEnabled} disabled={!connection || !config || configMutation.isPending} aria-label="Enable sandboxing for Bash commands" onCheckedChange={(enabled) => void changeConfig({ sandbox: { enabled } })} />} />
      {sandboxEnabled && config?.availability.githubToken ? (
        <SettingsRow semanticId="sandbox-credential-github" title="Protected GitHub access"
          description="GitHub requests work without exposing the token."
          info="Adds GitHub authentication to approved HTTPS requests without showing the token to commands."
          control={<Switch checked={config.value.sandbox.passGithubToken} disabled={!connection || configMutation.isPending} aria-label="Proxy GitHub authentication for sandboxed commands" onCheckedChange={(passGithubToken) => void changeConfig({ sandbox: { passGithubToken } })} />} />
      ) : null}
    </div>
  );
}
