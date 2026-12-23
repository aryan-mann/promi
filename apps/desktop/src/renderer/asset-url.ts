import { pageGeneration } from "@promi/client";

/** Production chunks and public assets share the host's immutable generation directory. */
export function assetUrl(path: string): string {
  const generation = pageGeneration();
  return generation
    ? `/__promi/assets/${encodeURIComponent(generation)}/assets/${path}`
    : `${import.meta.env.BASE_URL}assets/${path}`;
}
