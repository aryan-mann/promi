import { selectModelProvider } from "@promi/client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { coreStateKey, useCoreConnection } from "./app-state-query.js";
import type { SetupChoice, SetupDraft } from "./model-onboarding-state.js";

/** Keep the draft across a detour to Vault settings. Never store keys or OAuth data here. */
export function useModelSetup() {
  const [draft, setDraft] = useState<SetupDraft>({});
  const connection = useCoreConnection();
  const client = useQueryClient();
  const selection = useMutation({
    mutationFn: async ({ provider, model }: SetupChoice) => {
      if (!connection) throw new Error("Promi is not connected");
      // This operation can also start Main Chat. Only invoke it from Start chatting.
      await selectModelProvider(connection, provider, model);
      await client.invalidateQueries({ queryKey: coreStateKey(connection, "models") }, { throwOnError: true });
    },
    onSuccess: () => setDraft({}),
  });
  return { draft, setDraft, selection };
}
