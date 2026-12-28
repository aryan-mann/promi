import { fetchLifecycleStatus } from "@promi/client";
import type { SupervisorStatus } from "@promi/protocol";
import { queryOptions } from "@tanstack/react-query";

const electronStatus: SupervisorStatus = {
  supported: false, reason: "Use the launcher to restart this app.",
  generation: null, rollbackAvailable: false, job: null,
  applicationState: "stopped", availableActions: [], recoveryRequired: false,
};

export function lifecycleStatusOptions() {
  return queryOptions({
    queryKey: ["host", "lifecycle"],
    queryFn: ({ signal }) => window.promi ? Promise.resolve(electronStatus) : fetchLifecycleStatus(signal),
    // Host status stays available while the application is restarting.
    refetchInterval: 2_000,
    refetchOnMount: "always",
    retry: false,
  });
}
