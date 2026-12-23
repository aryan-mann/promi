/** The document identity never follows connection discovery across a promotion. */
export function pageGeneration(): string | undefined {
  // This package is also imported by the plain-Node core; do not require DOM
  // declarations merely to read an optional browser-owned capability.
  const document = Reflect.get(globalThis, "document");
  if (!document || typeof document.querySelector !== "function") return undefined;
  const content: unknown = document.querySelector('meta[name="promi-generation"]')?.getAttribute("content");
  return typeof content === "string" && content ? content : undefined;
}

export function generationsMatch(page: string | undefined, host: string | undefined): boolean {
  return page === host;
}

export function generationHeaders(generation: string | undefined, input?: ConstructorParameters<typeof Headers>[0]): Headers {
  const headers = new Headers(input);
  if (generation) headers.set("X-Promi-Generation", generation);
  return headers;
}

export function generationUrl(input: string, generation: string | undefined): string {
  const url = new URL(input);
  if (generation) url.searchParams.set("promiGeneration", generation);
  return url.toString();
}
