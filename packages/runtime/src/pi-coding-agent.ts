/**
 * The slice of `@earendil-works/pi-coding-agent` that Pi packages loaded by
 * `loadPiProviderPackage()` may import. Promi maps that specifier here for the package's own files
 * only; anything not exported fails at import, so an unsupported package is obvious.
 */
import { homedir } from "node:os";
import { join } from "node:path";

/** Promi's profile agent folder (`PI_CODING_AGENT_DIR`), where Pi packages keep their own files. */
export function getAgentDir(): string {
  return process.env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
}

const queues = new Map<string, Promise<void>>();
/** Run `fn` after earlier mutations of the same path in this process finish. */
export async function withFileMutationQueue<T>(path: string, fn: () => Promise<T>): Promise<T> {
  const previous = queues.get(path) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => { release = resolve; });
  const tail = previous.then(() => current);
  queues.set(path, tail);
  await previous;
  try { return await fn(); }
  finally { release(); if (queues.get(path) === tail) queues.delete(path); }
}
