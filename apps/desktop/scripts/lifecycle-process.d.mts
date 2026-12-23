import type { CoreConnection, SupervisorDiagnostics } from "@promi/protocol";
export function processAlive(pid: number): boolean;
export function inspectProfileOwner(profileRoot: string): NonNullable<SupervisorDiagnostics["profileOwner"]> | null;
export class ProfileBusyError extends Error { constructor(pid: number | null); }
export function assertProfileIdle(profileRoot: string): void;
export function claimSupervisor(directory: string): { release(): void };
export function validateCoreConnection(value: unknown): CoreConnection;
export function createCoreReadinessReader(): (chunk: string) => CoreConnection | undefined;
/** Only introduce a profile override for isolation or a different host-selected profile. */
export function coreProfileEnvironment(
  profileRoot?: string,
  isolatedProfile?: boolean,
  env?: Readonly<Record<string, string | undefined>>,
): { PROMI_PROFILE_HOME?: string; PROMI_SHARED_AGENTS_DIR?: string; PROMI_MAIN_CHAT_GREETING?: string };
export function launchCore(entry: string, cwd: string, options: {
  key: string;
  lifecycleUrl: string;
  /** Host-selected profile, never a browser-supplied path. */
  profileRoot?: string;
  /** Empty probe profile: also isolate shared resources and disable greetings. */
  isolatedProfile?: boolean;
  cacheDirectory?: string;
  onLog?: (text: string) => void;
  onCredential?: (secret: string) => void;
  onExit?: (exit: { code: number | null; signal: NodeJS.Signals | null }) => void;
}): {
  pid: number | undefined;
  readonly connection: CoreConnection | undefined;
  ready: Promise<CoreConnection>;
  health(): Promise<void>;
  drain(paused?: boolean, options?: { inspect?: true; notice?: true; interrupt?: string }): Promise<{ paused: boolean; active: number; gracefulInterrupt?: true }>;
  /** `forceAfterMs` ends this exact child if it has not exited by then. Only after a person chose to stop work. */
  stop(options?: { forceAfterMs?: number }): Promise<void>;
};
