export type LoginShellEnvironment =
  | { state: "loaded"; shell: string; environment: Record<string, string> }
  | { state: "unavailable"; shell?: string; reason: string }
  | { state: "skipped"; reason: string };

/** `PROMI_SHELL_ENV_TIMEOUT` in seconds; `0` turns loading off. */
export function shellEnvironmentTimeoutMs(env?: NodeJS.ProcessEnv): number;

/** The account's login shell, falling back to `SHELL`. */
export function accountShell(env?: NodeJS.ProcessEnv): string | undefined;

/** Run the interactive login shell once and capture its environment; reasons never contain values. */
export function readLoginShellEnvironment(options?: {
  env?: NodeJS.ProcessEnv;
  shell?: string;
  timeoutMs?: number;
  nodePath?: string;
}): Promise<LoginShellEnvironment>;

/** Login-shell variables underneath the ones the service manager set for Promi. */
export function mergeServiceEnvironment(
  shellEnvironment: Readonly<Record<string, string>>,
  serviceEnvironment: Readonly<NodeJS.ProcessEnv>,
): Record<string, string>;
