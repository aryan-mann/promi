import { listPluginContributions, readPluginContributionEntry } from "@promi/client";
import type { CoreConnection, PluginContribution } from "@promi/protocol";
import { queryOptions, skipToken } from "@tanstack/react-query";

/** Contributions follow the settings revision: enabling, disabling or activating a plugin refreshes them. */
export function pluginContributionsOptions(connection: CoreConnection | undefined, settingsRevision: number | undefined) {
  return queryOptions({
    queryKey: [
      "core",
      connection?.serverId ?? "pending",
      connection?.httpOrigin ?? "pending",
      "plugin-contributions",
      settingsRevision ?? null,
    ] as const,
    queryFn: connection && settingsRevision !== undefined
      ? ({ signal }) => listPluginContributions(connection, signal)
      : skipToken,
    staleTime: Infinity,
  });
}

/** Keyed by generation, so a changed entry document is fetched (and mounted) afresh. */
export function pluginContributionEntryOptions(connection: CoreConnection | undefined, contribution: PluginContribution) {
  return queryOptions({
    queryKey: [
      "core",
      connection?.serverId ?? "pending",
      connection?.httpOrigin ?? "pending",
      "plugin-contribution-entry",
      contribution.plugin,
      contribution.id,
      contribution.generation,
    ] as const,
    queryFn: connection
      ? ({ signal }) => readPluginContributionEntry(connection, contribution.plugin, contribution.id, signal)
      : skipToken,
    staleTime: Infinity,
  });
}

/** File viewers that open this path, most specific suffix first; ties keep plugin order. */
export function fileViewersFor(contributions: readonly PluginContribution[], path: string): PluginContribution[] {
  const name = (path.split(/[\\/]/).at(-1) ?? path).toLowerCase();
  const matches: Array<{ contribution: PluginContribution; length: number }> = [];
  for (const contribution of contributions) {
    if (contribution.kind !== "fileViewer") continue;
    const suffix = contribution.fileSuffixes
      .filter((candidate) => name.endsWith(candidate.toLowerCase()) && name.length > candidate.length)
      .sort((a, b) => b.length - a.length)[0];
    if (suffix) matches.push({ contribution, length: suffix.length });
  }
  return matches.sort((a, b) => b.length - a.length).map((match) => match.contribution);
}
