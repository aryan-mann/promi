import { reloadApp } from "@promi/client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";

import { coreStateKey, useCoreConnection } from "../app-state-query.js";
import { toast } from "./ui/toast.js";
import { SettingsIconButton, SettingsRow } from "./SettingsSection.js";

export function SettingsReloadButton({ onReloaded, header = false }: { onReloaded(): void; header?: boolean }) {
  const connection = useCoreConnection();
  const queryClient = useQueryClient();
  const mutation = useMutation({
    meta: { kind: "reload" },
    mutationFn: async () => {
      if (!connection) throw new Error("Promi is not connected");
      return reloadApp(connection);
    },
    retry: false,
    onSuccess: () => {
      if (connection) {
        void queryClient.invalidateQueries({ queryKey: coreStateKey(connection, "settings") });
        void queryClient.invalidateQueries({ queryKey: coreStateKey(connection, "models") });
      }
      onReloaded();
      if (header) toast.add({ title: "Reloaded" });
    },
    onError: (error) => { if (header) toast.add({ title: error.message, type: "error" }); },
  });

  const control = <SettingsIconButton label={mutation.isPending ? "Reloading…" : "Reload"} icon={RefreshCw}
    spinning={mutation.isPending} disabled={!connection || mutation.isPending} onClick={() => mutation.mutate()} />;
  if (header) return control;

  return (
    <SettingsRow semanticId="settings-reload-control" title="Reload resources"
      description="Refresh settings, tools and prompts."
      info="Re-reads settings, plugins, skills and credentials. Updates wait for active work to finish. Unchanged connections stay open."
      status={mutation.isPending ? <p role="status">Reloading…</p>
        : mutation.isSuccess ? <p role="status" className="settings-result">Resources refreshed.</p>
        : mutation.error ? <p className="settings-result error" role="alert">{mutation.error.message}</p>
        : !connection ? <p role="status">Reconnect to reload resources.</p> : null}
      control={control} />
  );
}
