import { AsyncLocalStorage } from "node:async_hooks";

/** Call-scoped, never a per-chat flag: a concurrent human operation keeps its normal UI authority. */
interface UnattendedScope {
  consumeOutput?(bytes: number, newlines: number): void;
}
const unattended = new AsyncLocalStorage<UnattendedScope>();

export function isUnattended(): boolean {
  return unattended.getStore() !== undefined;
}

export function runUnattended<T>(operation: () => Promise<T>, scope: UnattendedScope = {}): Promise<T> {
  return unattended.run(scope, operation);
}

/** Capture at admission: a queued Bash worker may start from another call's async resource. */
export function unattendedOutputConsumer(): ((bytes: number, newlines: number) => void) | undefined {
  return unattended.getStore()?.consumeOutput;
}

/** Cover plaintext and JSON/JavaScript literals, including quotes, newlines and backslashes. */
export function credentialLiteralVariants(credentials: readonly string[]): string[] {
  return [...new Set(credentials.filter(Boolean).flatMap((secret) => [secret, JSON.stringify(secret).slice(1, -1)]))]
    .sort((a, b) => b.length - a.length);
}

export function redactCredentialLiterals(text: string, credentials: readonly string[]): string {
  for (const literal of credentialLiteralVariants(credentials)) text = text.split(literal).join("[redacted]");
  return text;
}
