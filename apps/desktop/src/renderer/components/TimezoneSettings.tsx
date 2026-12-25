import { updateConfig } from "@promi/client";
import type { CoreStateEnvelope } from "@promi/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { invalidateCoreState, settingsStateOptions, useCoreConnection } from "../app-state-query.js";
import { useState } from "react";
import { Button } from "./ui/button.js";
import { useSettingsDraft } from "./SettingsDraftGuard.js";
import { SettingsRow } from "./SettingsSection.js";

const selectTimezone = (state: Extract<CoreStateEnvelope, { section: "settings" }>) =>
  state.state.config.value.timezone;

export function TimezoneSettings() {
  const connection = useCoreConnection();
  const queryClient = useQueryClient();
  const { data: timezone } = useQuery({ ...settingsStateOptions(connection), select: selectTimezone });
  const [device] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  const [zones] = useState(() => ["UTC", ...Intl.supportedValuesOf("timeZone")]);
  const [draft, setDraft] = useState<string>();
  const current = timezone || device;
  const dirty = draft !== undefined && draft !== current;
  useSettingsDraft(dirty);
  const save = useMutation({
    mutationFn: async (value: string) => {
      if (!connection) throw new Error("Promi is still connecting");
      return updateConfig(connection, { timezone: value });
    },
    onSuccess: async () => {
      if (connection) await invalidateCoreState(queryClient, connection, "settings");
      setDraft(undefined);
    },
  });

  return (
    <SettingsRow
      semanticId="timezone-settings"
      title="Timezone"
      htmlFor="user-timezone"
      description="Used for new automation schedules."
      info="Defaults to the device timezone. Changes apply to new schedules across your devices."
      status={save.error ? <p role="alert" className="settings-result error">{save.error.message}</p> : null}
      control={<>
        <select id="user-timezone" aria-label="Timezone" className="app-input profile-timezone"
          disabled={!connection || save.isPending} value={draft ?? current}
          onChange={event => { setDraft(event.target.value); save.reset(); }}>
          {[...new Set([device, ...zones, current])].map(zone =>
            <option key={zone} value={zone}>{zone.replaceAll("_", " ")}{zone === device ? " (device)" : ""}</option>)}
        </select>
        {dirty ? <Button size="sm" disabled={!connection || save.isPending}
          onClick={() => save.mutate(draft)}>Save</Button> : null}
      </>}
    />
  );
}
