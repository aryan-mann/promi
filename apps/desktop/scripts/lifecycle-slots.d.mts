export type SlotName = "A" | "B";
export class DependencyChangeError extends Error { constructor(); }
export class CheckoutError extends Error { constructor(cause: unknown); }
export class SlotStateError extends Error { constructor(message: string, cause?: unknown); }
export class DependencyInstallError extends Error { constructor(cause?: unknown); }
export interface SlotRef { id: string; slot: SlotName }
export interface SlotDescriptor extends SlotRef {
  coreEntry: string;
  rendererOutput: string;
  sourceFingerprint: string;
  /** Old copied-slot byte seal, or dependency declarations + runtime identity. */
  dependenciesFingerprint: string;
  dependenciesFingerprintVersion: 1 | 2 | 3 | 4;
  /** Non-renderer source + dependency identity, not a migration promise. */
  compatibilityFingerprint: string;
  outputFingerprint: string;
}
export interface BuildRequest {
  signal?: AbortSignal;
  onLog?: (chunk: string, stream?: "stdout" | "stderr") => void;
  onPhase?: (phase: "installing" | "building") => void;
}
export interface SnapshotBuildRequest extends BuildRequest {
  snapshotRoot: string;
}
export interface SlotsManager {
  state(): {
    current: SlotRef | null;
    standby: SlotRef | null;
    candidate: SlotDescriptor | null;
    building: boolean;
  };
  current(): Promise<SlotDescriptor | null>;
  standby(): Promise<SlotDescriptor | null>;
  buildCandidate(request?: BuildRequest): Promise<SlotDescriptor>;
  /** Commit only AFTER host health checks; standby publication requires compatibility equality. */
  publish(candidate: SlotDescriptor): Promise<SlotDescriptor>;
  discardCandidate(): Promise<void>;
  close(): Promise<void>;
}
export function buildLocalSnapshot(request: SnapshotBuildRequest): Promise<void>;
/** Caller exclusively owns this private root across processes. Root must be outside checkout. */
export function openSlots(
  root: string,
  repositoryRoot: string,
  options?: {
    runBuild?: (request: SnapshotBuildRequest) => Promise<void>;
    /** Preserve a validated current generation if only standby metadata is invalid. */
    repairStandby?: boolean;
    /** Verify the running generation before any inactive-slot repair. */
    expectedCurrent?: SlotRef;
  },
): Promise<SlotsManager>;
