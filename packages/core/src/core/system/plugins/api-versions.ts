/** SDK-free resource/UI compatibility metadata. Native code uses its separate contract. */
export const PROMI_PLUGIN_API_VERSIONS: readonly number[] = [1, 2, 3, 4];
export function pluginApiVersionProblem(declared: number): string | undefined {
  if (PROMI_PLUGIN_API_VERSIONS.includes(declared)) return undefined;
  return `It needs Promi plugin API ${String(declared)}, and this Promi provides ${PROMI_PLUGIN_API_VERSIONS.join(", ")}. ` +
    "Update Promi, or use a release of the plugin made for this version. It was not activated.";
}
