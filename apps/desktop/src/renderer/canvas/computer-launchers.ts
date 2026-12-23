import { Monitor } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useCoreConnection } from "../app-state-query.js";
import { computerProvidersOptions } from "./computer-queries.js";
import { canvasTab, type LaunchableCanvasTab } from "./registry.js";

/** No installed provider means no computer launcher; no bundled desktop driver is implied. */
export function useComputerLaunchers(): LaunchableCanvasTab[] {
  const connection = useCoreConnection();
  const providers = useQuery(computerProvidersOptions(connection));
  return (providers.data ?? []).map((provider) => ({
    label: provider.label, description: provider.description, icon: Monitor,
    tab: canvasTab({ kind: "computer", config: { plugin: provider.plugin, provider: provider.id } }),
  }));
}
