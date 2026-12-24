export function selectDesktopProfile(userData: string, env?: NodeJS.ProcessEnv): string;
export function claimDesktopProfile(userData: string, dist: string): Promise<{ release(): void }>;
