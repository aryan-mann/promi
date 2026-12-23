import { updateConfig } from "@promi/client";
import {
  compactionThinkingSchema,
  type CompactionModelSettingsUpdate,
  type CoreStateEnvelope,
} from "@promi/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId } from "react";

import {
  invalidateCoreState,
  settingsStateOptions,
  useCoreConnection,
} from "../app-state-query.js";
import { ModelEffortSelect } from "./ModelEffortSelect.js";
import { SettingsRow } from "./SettingsSection.js";

const selectCompaction = (
  envelope: Extract<CoreStateEnvelope, { section: "settings" }>,
) => envelope.state.config.value.compaction;

/** Chooses the model and effort that write chat summaries when a long conversation is compacted. */
export function CompactionModelSettings() {
  const id = useId();
  const connection = useCoreConnection();
  const queryClient = useQueryClient();
  const { data: compaction } = useQuery({
    ...settingsStateOptions(connection),
    select: selectCompaction,
  });
  const save = useMutation({
    mutationFn: async (update: CompactionModelSettingsUpdate) => {
      if (!connection) throw new Error("Promi is still connecting");
      return updateConfig(connection, { compaction: update });
    },
    onSuccess: () => {
      if (connection) void invalidateCoreState(queryClient, connection, "settings");
    },
  });
  if (!compaction) return null;

  return (
    <SettingsRow semanticId="compaction-model-settings" title="Summary model" htmlFor={id}
      description="Writes the summary of older messages."
      info="When a chat gets long, older messages are replaced by a summary. This model writes it. If it is unavailable, the chat uses its own model."
      status={save.error ? <p role="alert" className="settings-result error">{save.error.message}</p> : null}
      control={<ModelEffortSelect
            id={id}
            model={compaction.model}
            defaultModel={{ value: "", label: "Same as chat" }}
            effort={{ value: compaction.thinking, allowed: compactionThinkingSchema.options }}
            disabled={!connection || save.isPending}
            onModelChange={(model) => save.mutate({ model })}
            onEffortChange={(thinking) => {
              const parsed = compactionThinkingSchema.safeParse(thinking);
              if (parsed.success) save.mutate({ thinking: parsed.data });
            }}
          />} />
  );
}
