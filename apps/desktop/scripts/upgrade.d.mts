export const RELEASE_REPOSITORY: string;

export interface InstallIdentity {
  kind: "release" | "source";
  version: string;
  commit: string | undefined;
  target: string | undefined;
  installRoot: string | undefined;
}

export function readInstallIdentity(bundleRoot: string): InstallIdentity;
export function versionLine(identity: InstallIdentity): string;
export function compareVersions(left: string, right: string): -1 | 0 | 1;
export function latestReleaseTag(run?: (args: string[]) => string): string;
export function fetchInstaller(run?: (args: string[]) => string): string;
