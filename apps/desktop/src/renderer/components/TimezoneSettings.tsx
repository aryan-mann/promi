import { updateConfig } from "@promi/client";
import type { CoreStateEnvelope } from "@promi/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { invalidateCoreState, settingsStateOptions, useCoreConnection } from "../app-state-query.js";
import { SettingsRow, SettingsTextField } from "./SettingsSection.js";

const selectTimezone = (state: Extract<CoreStateEnvelope, { section: "settings" }>) =>
  state.state.config.value.timezone;

export function TimezoneSettings() {
  const connection = useCoreConnection();
  const queryClient = useQueryClient();
  const { data: timezone } = useQuery({ ...settingsStateOptions(connection), select: selectTimezone });
  const save = useMutation({
    mutationFn: async (value: string) => {
      if (!connection) throw new Error("Promi is still connecting");
      return updateConfig(connection, { timezone: value });
    },
    onSuccess: () => {
      if (connection) void invalidateCoreState(queryClient, connection, "settings");
    },
  });

  return (
    <SettingsRow
      semanticId="timezone-settings"
      title="Timezone"
      htmlFor="user-timezone"
      description="Used for new automation schedules."
      info="An IANA name such as Europe/London or Asia/Kolkata. Changing it does not change schedules you already made."
      status={save.error ? <p role="alert" className="settings-result error">{save.error.message}</p> : null}
      control={<SettingsTextField key={timezone ?? ""} id="user-timezone" label="Timezone" value={timezone ?? ""}
        placeholder="Asia/Kolkata" required maxLength={200} disabled={!connection} pending={save.isPending}
        onSave={(value) => save.mutateAsync(value)} />}
    />
  );
}
