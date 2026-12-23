export const codingAgentPackage: string;
export interface NativeGraphContext {
  getModuleIds(): IterableIterator<string>;
  getModuleInfo(id: string): { importedIds: readonly string[]; dynamicallyImportedIds: readonly string[] } | null;
}
export function assertNoCodingAgent(id: string): void;
export function auditNativeModuleClosure(context: NativeGraphContext, roots?: readonly string[]): void;
export function nativeProductionGraph(): { name: string; generateBundle(this: NativeGraphContext): void };
export function assertNativePackageClosure(root: string): { visitedPaths: number };
export function assertNativeAsarClosure(archive: string, asar: {
  listPackage(archive: string): string[];
  extractFile(archive: string, entry: string): { toString(encoding: string): string };
}): void;
